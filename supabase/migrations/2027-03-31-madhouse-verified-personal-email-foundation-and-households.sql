-- Install the missing staff-verified personal-email foundation, then apply
-- the household import override without deleting source or verification evidence.
begin;
set local lock_timeout='5s';
set local statement_timeout='60s';

do $preflight$
begin
  if to_regclass('public.club_organisations') is null
     or to_regclass('public.club_customers') is null
     or to_regclass('public.club_members') is null
     or to_regclass('public.club_audit_events') is null
     or to_regprocedure('public.club_capability_allowed(uuid,uuid,text)') is null
     or to_regprocedure('public.club_imported_member_email_is_ambiguous(uuid,uuid,text)') is null
     or to_regprocedure('public.club_madhouse_member_activation_candidate_state(uuid)') is null
     or to_regprocedure('public.club_preview_madhouse_member_activation_invitations(uuid)') is null then
    raise exception 'Verified personal-email prerequisites are missing';
  end if;
end;
$preflight$;

-- The verification record is private and customer-scoped. There is deliberately
-- no organisation-wide unique email index: historic household contacts can
-- appear on several import rows while one current customer address is verified.
create table if not exists public.club_member_activation_email_verifications (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.club_organisations(id) on delete cascade,
  customer_id uuid not null,
  email_normalized text not null,
  verification_method text not null check (verification_method in ('in_person','member_confirmed')),
  verification_note text not null check (char_length(verification_note) between 8 and 500),
  verified_by uuid not null references auth.users(id),
  verified_at timestamptz not null default now(),
  unique (organisation_id,customer_id),
  foreign key (customer_id,organisation_id) references public.club_customers(id,organisation_id) on delete cascade
);
alter table public.club_member_activation_email_verifications enable row level security;
revoke all on table public.club_member_activation_email_verifications from public,anon,authenticated;
drop index if exists public.club_member_activation_email_verifications_unique_email;

create or replace function public.club_verify_member_personal_email(
  p_organisation_id uuid,p_customer_id uuid,p_email text,p_method text,p_note text
) returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare c public.club_customers%rowtype; email_value text:=lower(btrim(coalesce(p_email,''))); actor_role text; v public.club_member_activation_email_verifications%rowtype; email_changed boolean:=false;
begin
  if auth.uid() is null or not public.club_capability_allowed(p_organisation_id,auth.uid(),'members.link_account') then
    raise exception 'Member email verification is not permitted' using errcode='42501';
  end if;
  if p_method not in ('in_person','member_confirmed') or char_length(btrim(coalesce(p_note,''))) not between 8 and 500 then
    raise exception 'Record how the member confirmed control of this personal email' using errcode='22023';
  end if;
  -- Serialize staff verification writes within the organisation so two
  -- concurrent confirmations cannot both pass the current-email check.
  perform pg_advisory_xact_lock(hashtextextended(p_organisation_id::text,0));
  perform 1 from public.club_customers other
    where other.organisation_id=p_organisation_id and lower(btrim(coalesce(other.email,'')))=email_value
    for update;
  select * into c from public.club_customers where id=p_customer_id and organisation_id=p_organisation_id for update;
  if not found or c.user_id is not null or email_value !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' then
    raise exception 'The unlinked member and a valid personal email are required' using errcode='22023';
  end if;
  if exists(select 1 from public.club_customers other where other.organisation_id=p_organisation_id and other.id<>c.id and lower(btrim(other.email))=email_value) then
    raise exception 'This email is shared by another member record; record a separate personal email for this member' using errcode='23505';
  end if;
  if exists(
    select 1 from auth.users u
    join public.club_customers linked on linked.organisation_id=p_organisation_id and linked.user_id=u.id
    where lower(btrim(coalesce(u.email,'')))=email_value and linked.id<>c.id
  ) then
    raise exception 'This email belongs to an R12 account linked to another customer record' using errcode='23505';
  end if;
  if lower(btrim(coalesce(c.email,''))) is distinct from email_value then
    email_changed:=true;
    update public.club_customers set email=email_value,updated_at=now() where id=c.id and organisation_id=p_organisation_id returning * into c;
  end if;
  insert into public.club_member_activation_email_verifications(organisation_id,customer_id,email_normalized,verification_method,verification_note,verified_by)
  values(p_organisation_id,c.id,email_value,p_method,btrim(p_note),auth.uid())
  on conflict(organisation_id,customer_id) do update set email_normalized=excluded.email_normalized,
    verification_method=excluded.verification_method,verification_note=excluded.verification_note,
    verified_by=excluded.verified_by,verified_at=now()
  returning * into v;
  select role into actor_role from public.club_members where organisation_id=p_organisation_id and user_id=auth.uid() and active;
  insert into public.club_audit_events(organisation_id,actor_user_id,actor_role,action,target_type,target_id,reason,metadata)
  values(p_organisation_id,auth.uid(),actor_role,'member.activation_email_personally_verified','customer',c.id,
    btrim(p_note),jsonb_build_object('method',p_method,'email_changed',email_changed,'verification_id',v.id));
  return jsonb_build_object('customerId',c.id,'verifiedAt',v.verified_at,'status','verified_personal_email');
end; $$;

create or replace function public.club_imported_member_email_is_ambiguous(
  p_organisation_id uuid,p_customer_id uuid,p_email text
) returns boolean language plpgsql stable security definer set search_path=pg_catalog,public as $$
declare
  v_row_count integer;
  v_reference_count integer;
  v_missing_reference_count integer;
  v_unmapped_count integer;
  v_identity_customer_count integer;
  v_name_count integer;
  v_home_count integer;
  v_phone_count integer;
  v_name_mismatch boolean;
begin
  if p_email is null or btrim(p_email)='' then return true; end if;
  if (select count(*) from public.club_customers c
      where c.organisation_id=p_organisation_id
        and lower(btrim(coalesce(c.email,'')))=lower(btrim(p_email)))<>1 then
    return true;
  end if;

  -- A staff-recorded, per-customer verification is stronger than historical
  -- import snapshots. Current customer-email uniqueness above remains mandatory.
  if exists(select 1 from public.club_member_activation_email_verifications v
      where v.organisation_id=p_organisation_id and v.customer_id=p_customer_id
        and v.email_normalized=lower(btrim(p_email))) then
    return false;
  end if;

  select count(*)::integer,
    count(distinct nullif(btrim(r.normalized_values->>'legacyReference'),''))::integer,
    count(*) filter(where nullif(btrim(r.normalized_values->>'legacyReference'),'') is null)::integer,
    count(*) filter(where i.customer_id is null)::integer,
    count(distinct i.customer_id)::integer,
    count(distinct nullif(regexp_replace(lower(btrim(coalesce(
      nullif(r.normalized_values->>'fullName',''),
      concat_ws(' ',nullif(r.normalized_values->>'firstName',''),nullif(r.normalized_values->>'lastName',''))
    ))),'[[:space:]]+',' ','g'),''))::integer,
    count(distinct nullif(regexp_replace(lower(btrim(coalesce(r.normalized_values->>'homeLocation',''))),'[[:space:]]+',' ','g'),''))::integer,
    count(distinct nullif(regexp_replace(coalesce(r.normalized_values->>'phone',''),'[^0-9]','','g'),''))::integer,
    coalesce(bool_or(
      nullif(regexp_replace(lower(btrim(coalesce(
        nullif(r.normalized_values->>'fullName',''),
        concat_ws(' ',nullif(r.normalized_values->>'firstName',''),nullif(r.normalized_values->>'lastName',''))
      ))),'[[:space:]]+',' ','g'),'') is not null
      and (i.customer_id is null or nullif(regexp_replace(lower(btrim(coalesce(mapped.display_name,''))),'[[:space:]]+',' ','g'),'') is null
        or nullif(regexp_replace(lower(btrim(coalesce(
          nullif(r.normalized_values->>'fullName',''),
          concat_ws(' ',nullif(r.normalized_values->>'firstName',''),nullif(r.normalized_values->>'lastName',''))
        ))),'[[:space:]]+',' ','g'),'')<>nullif(regexp_replace(lower(btrim(coalesce(mapped.display_name,''))),'[[:space:]]+',' ','g'),''))
    ),false)
  into v_row_count,v_reference_count,v_missing_reference_count,v_unmapped_count,
    v_identity_customer_count,v_name_count,v_home_count,v_phone_count,v_name_mismatch
  from public.club_member_import_rows r
  left join public.club_member_import_identities i
    on i.organisation_id=r.organisation_id and i.source_system='clubmanager'
      and i.source_member_reference=nullif(btrim(r.normalized_values->>'legacyReference'),'')
  left join public.club_customers mapped
    on mapped.organisation_id=i.organisation_id and mapped.id=i.customer_id
  where r.organisation_id=p_organisation_id
    and lower(btrim(coalesce(r.normalized_values->>'email','')))=lower(btrim(p_email));

  if v_row_count>1 and (
    v_reference_count<>1 or v_missing_reference_count<>0 or v_unmapped_count<>0
    or v_identity_customer_count<>1 or v_name_count>1 or v_home_count>1 or v_phone_count>1
    or v_name_mismatch
    or not exists(
      select 1 from public.club_member_import_rows r
      join public.club_member_import_identities i on i.organisation_id=r.organisation_id
        and i.source_system='clubmanager'
        and i.source_member_reference=nullif(btrim(r.normalized_values->>'legacyReference'),'')
      where r.organisation_id=p_organisation_id
        and lower(btrim(coalesce(r.normalized_values->>'email','')))=lower(btrim(p_email))
        and i.customer_id=p_customer_id
    )
  ) then return true; end if;

  -- Shared contracts are a separate household signal even when the import
  -- export omitted its household-reference column.
  if exists(
    select 1 from public.club_customers customer
    join public.club_membership_holders h on h.organisation_id=customer.organisation_id
      and (h.customer_id=customer.id or (customer.user_id is not null and h.user_id=customer.user_id))
    join public.club_membership_shared_contracts sc on sc.organisation_id=h.organisation_id
      and sc.membership_id=h.membership_id
    where customer.organisation_id=p_organisation_id and customer.id=p_customer_id
  ) then return true; end if;

  return exists(
    select 1 from public.club_member_import_identities i
    join public.club_member_import_rows r on r.organisation_id=i.organisation_id
      and r.normalized_values->>'legacyReference'=i.source_member_reference
    join public.club_member_import_batches b on b.id=r.batch_id and b.organisation_id=r.organisation_id
    where i.organisation_id=p_organisation_id and i.customer_id=p_customer_id and i.source_system='clubmanager'
      and nullif(btrim(coalesce(r.raw_values->>(b.mapping->>'householdReference'),
        r.raw_values->>'shared_contract_id',r.raw_values->>'household_reference')),'') is not null
  );
end; $$;

create or replace function public.club_preview_madhouse_member_activation_invitations(p_organisation_id uuid)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public,auth as $$
declare v_rows jsonb; v_counts jsonb; v_eligible integer;
begin
  if auth.uid() is null or p_organisation_id<>'fa44592a-1593-4ad3-a621-63a4a4bcbceb'
    or not public.club_capability_allowed(p_organisation_id,auth.uid(),'members.link_account')
    or not exists(select 1 from public.club_members m where m.organisation_id=p_organisation_id
      and m.user_id=auth.uid() and m.active and m.role in ('owner','gym_admin')) then
    raise exception 'Member invitation management is not permitted' using errcode='42501';
  end if;

  with active_memberships as materialized (
    select m.id,m.organisation_id,m.product_id
    from public.club_memberships m
    join public.club_product_entitlements pe on pe.organisation_id=m.organisation_id
      and pe.product_id=m.product_id and pe.entitlement_key='gym_access'
    where m.organisation_id=p_organisation_id and m.status='active'
      and m.starts_at<=now() and (m.ends_at is null or m.ends_at>now())
  ), active_customer_ids as materialized (
    select h.customer_id customer_id
    from public.club_membership_holders h
    join active_memberships m on m.id=h.membership_id and m.organisation_id=h.organisation_id
    where h.organisation_id=p_organisation_id and h.customer_id is not null
    union
    select c.id
    from public.club_customers c
    join public.club_membership_holders h on h.organisation_id=c.organisation_id and h.user_id=c.user_id
    join active_memberships m on m.id=h.membership_id and m.organisation_id=h.organisation_id
    where c.organisation_id=p_organisation_id and c.user_id is not null
  ), active_customers as materialized (
    select c.id,c.display_name,c.email,c.user_id,
      lower(btrim(coalesce(c.email,''))) normalized_email
    from active_customer_ids a join public.club_customers c on c.id=a.customer_id
    where c.organisation_id=p_organisation_id
  ), customer_email_counts as materialized (
    select lower(btrim(coalesce(c.email,''))) email,count(*)::integer row_count
    from public.club_customers c where c.organisation_id=p_organisation_id
    group by lower(btrim(coalesce(c.email,'')))
  ), import_email_counts as materialized (
    select lower(btrim(coalesce(r.normalized_values->>'email',''))) email,count(*)::integer row_count
    from public.club_member_import_rows r where r.organisation_id=p_organisation_id
      and nullif(btrim(r.normalized_values->>'email'),'') is not null
    group by lower(btrim(coalesce(r.normalized_values->>'email','')))
  ), household_customers as materialized (
    select distinct i.customer_id
    from public.club_member_import_identities i
    join public.club_member_import_rows r on r.organisation_id=i.organisation_id
      and r.normalized_values->>'legacyReference'=i.source_member_reference
    join public.club_member_import_batches b on b.id=r.batch_id and b.organisation_id=r.organisation_id
    where i.organisation_id=p_organisation_id and i.source_system='clubmanager'
      and nullif(btrim(coalesce(r.raw_values->>(b.mapping->>'householdReference'),
        r.raw_values->>'shared_contract_id',r.raw_values->>'household_reference')),'') is not null
  ), staff_verified_emails as materialized (
    select distinct v.customer_id,v.email_normalized
    from public.club_member_activation_email_verifications v
    where v.organisation_id=p_organisation_id
  ), auth_email_conflicts as materialized (
    -- Auth emails are unique in Supabase. bool_or keeps the result fail-safe if
    -- legacy data nevertheless contains multiple normalized matches.
    select lower(btrim(coalesce(u.email,''))) email,
      bool_or(exists(select 1 from public.club_customers linked
        where linked.organisation_id=p_organisation_id and linked.user_id=u.id)) has_linked_customer
    from auth.users u
    where lower(btrim(coalesce(u.email,''))) in (select normalized_email from active_customers where normalized_email<>'')
    group by lower(btrim(coalesce(u.email,'')))
  ), latest_invites as materialized (
    select distinct on (i.customer_id) i.customer_id,i.id,i.status,i.expires_at
    from public.club_madhouse_member_activation_invitations i
    where i.organisation_id=p_organisation_id
    order by i.customer_id,i.created_at desc,i.id desc
  ), classified as materialized (
    select c.*,
      case
        when c.user_id is not null then 'already_linked'
        when c.normalized_email='' then 'missing_email'
        when c.normalized_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' then 'invalid_email'
        when split_part(c.normalized_email,'@',2) in ('example.com','example.net','example.org','invalid','localhost')
          or split_part(c.normalized_email,'@',1) in ('admin','family','info','membership','noreply','no-reply','shared','test','unknown','placeholder')
          or split_part(c.normalized_email,'@',1) like '%placeholder%' then 'shared_or_placeholder'
        when coalesce(cc.row_count,0)>1 then 'shared_or_ambiguous_email'
        when (coalesce(ic.row_count,0)>1 or hc.customer_id is not null) and sve.customer_id is null then 'shared_or_ambiguous_email'
        when coalesce(aec.has_linked_customer,false) then 'account_link_conflict'
        else 'eligible'
      end eligibility,
      i.id invite_id,i.status invite_status,i.expires_at invite_expires_at
    from active_customers c
    left join customer_email_counts cc on cc.email=c.normalized_email
    left join import_email_counts ic on ic.email=c.normalized_email
    left join household_customers hc on hc.customer_id=c.id
    left join staff_verified_emails sve on sve.customer_id=c.id and sve.email_normalized=c.normalized_email
    left join auth_email_conflicts aec on aec.email=c.normalized_email
    left join latest_invites i on i.customer_id=c.id
  ), presented as materialized (
    select id, id customer_id,display_name,
      case when nullif(split_part(coalesce(email,''),'@',1),'') is null then 'Email unavailable'
        when split_part(email,'@',2)='' then 'Invalid email address'
        else left(split_part(email,'@',1),1)||'••••@'||split_part(email,'@',2) end masked_email,
      eligibility,
      case when invite_status='redeemed' then 'completed'
        when user_id is not null then 'already_linked'
        when invite_status in ('queued','sent') and invite_expires_at<=now() then 'expired'
        when invite_status in ('queued','sent') then invite_status
        when invite_status='failed' then 'failed'
        when invite_status='exception' then 'exception'
        when invite_status='revoked' then 'revoked'
        else eligibility end state,
      invite_id,invite_expires_at,
      (eligibility='eligible' and (invite_status is null or invite_status in ('failed','expired','revoked')
        or (invite_status in ('queued','sent') and invite_expires_at<=now()))) sendable
    from classified
  )
  select coalesce((select jsonb_agg(to_jsonb(p) order by lower(p.display_name)) from presented p),'[]'::jsonb),
    coalesce((select jsonb_object_agg(q.state,q.row_count) from
      (select p.state,count(*)::integer row_count from presented p group by p.state) q),'{}'::jsonb),
    (select count(*)::integer from presented p where p.sendable)
  into v_rows,v_counts,v_eligible;

  return jsonb_build_object('members',v_rows,'counts',v_counts,'eligible_count',coalesce(v_eligible,0));
end; $$;

do $postflight$
begin
  if to_regclass('public.club_member_activation_email_verifications') is null
     or to_regclass('public.club_member_activation_email_verifications_unique_email') is not null
     or not (select relrowsecurity from pg_class where oid='public.club_member_activation_email_verifications'::regclass)
     or has_table_privilege('authenticated','public.club_member_activation_email_verifications','select')
     or position('pg_advisory_xact_lock(hashtextextended(p_organisation_id::text,0))'
       in pg_get_functiondef('public.club_verify_member_personal_email(uuid,uuid,text,text,text)'::regprocedure))=0
     or position('club_member_activation_email_verifications'
       in pg_get_functiondef('public.club_imported_member_email_is_ambiguous(uuid,uuid,text)'::regprocedure))=0
     or position('staff_verified_emails'
       in pg_get_functiondef('public.club_preview_madhouse_member_activation_invitations(uuid)'::regprocedure))=0
     or not has_function_privilege('authenticated','public.club_verify_member_personal_email(uuid,uuid,text,text,text)','execute')
     or has_function_privilege('anon','public.club_verify_member_personal_email(uuid,uuid,text,text,text)','execute')
     or not has_function_privilege('authenticated','public.club_preview_madhouse_member_activation_invitations(uuid)','execute')
     or has_function_privilege('anon','public.club_preview_madhouse_member_activation_invitations(uuid)','execute') then
    raise exception 'Verified personal-email migration postflight failed';
  end if;
end;
$postflight$;

commit;
