begin;

do $preflight$
begin
  if to_regclass('public.club_customers') is null
     or to_regclass('public.club_membership_holders') is null
     or to_regclass('public.club_memberships') is null
     or to_regclass('public.club_product_entitlements') is null
     or to_regclass('public.club_entitlement_grants') is null
     or to_regclass('public.club_audit_events') is null
     or to_regclass('auth.users') is null
     or to_regprocedure('public.club_imported_member_email_is_ambiguous(uuid,uuid,text)') is null then
    raise exception 'Madhouse member account-link recovery prerequisites are missing';
  end if;
end;
$preflight$;

-- Private proof and staff-review records. Raw table access is never granted.
create table if not exists public.club_madhouse_member_link_recovery (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.club_organisations(id) on delete restrict,
  user_id uuid not null references auth.users(id) on delete cascade,
  customer_id uuid,
  original_email text not null check (length(original_email)<=254 and original_email ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'),
  email_digest text not null check (email_digest ~ '^[a-f0-9]{64}$'),
  ip_digest text not null check (ip_digest ~ '^[a-f0-9]{64}$'),
  code_digest text check (code_digest is null or code_digest ~ '^[a-f0-9]{64}$'),
  state text not null check (state in ('pending','staff_review','linked','expired','delivery_failed','closed')),
  attempts smallint not null default 0 check (attempts between 0 and 5),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  consumed_at timestamptz,
  reviewed_by uuid references auth.users(id) on delete restrict,
  reviewed_at timestamptz,
  review_reason text,
  foreign key(customer_id,organisation_id) references public.club_customers(id,organisation_id) on delete restrict,
  check ((reviewed_by is null and reviewed_at is null and review_reason is null)
    or (reviewed_by is not null and reviewed_at is not null and length(btrim(coalesce(review_reason,'')))>=8))
);
create index if not exists club_madhouse_member_link_recovery_user_created_idx on public.club_madhouse_member_link_recovery(user_id,created_at desc);
create index if not exists club_madhouse_member_link_recovery_ip_created_idx on public.club_madhouse_member_link_recovery(ip_digest,created_at desc);
create index if not exists club_madhouse_member_link_recovery_created_idx on public.club_madhouse_member_link_recovery(created_at);
create index if not exists club_madhouse_member_link_recovery_pending_idx on public.club_madhouse_member_link_recovery(user_id,expires_at desc) where state='pending';
alter table public.club_madhouse_member_link_recovery enable row level security;
revoke all on public.club_madhouse_member_link_recovery from public,anon,authenticated,service_role;

create or replace function public.club_begin_madhouse_member_link_recovery(
  p_user_id uuid,p_original_email text,p_email_digest text,p_ip_digest text,p_code_digest text
)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare
  v_org uuid; v_email text:=lower(btrim(coalesce(p_original_email,''))); v_count integer;
  v_customer public.club_customers%rowtype; v_verified timestamptz; v_id uuid; v_state text;
begin
  if coalesce(auth.role(),'')<>'service_role' then raise exception 'Service access required' using errcode='42501'; end if;
  if p_user_id is null or p_email_digest !~ '^[a-f0-9]{64}$' or p_ip_digest !~ '^[a-f0-9]{64}$'
     or p_code_digest !~ '^[a-f0-9]{64}$' or length(v_email)>254
     or v_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' then
    return jsonb_build_object('should_send',false);
  end if;
  select id into v_org from public.club_organisations where slug='madhouse-gym' and active;
  if v_org is null then return jsonb_build_object('should_send',false); end if;
  select email_confirmed_at into v_verified from auth.users where id=p_user_id;
  if v_verified is null then return jsonb_build_object('should_send',false); end if;
  -- Lock order is stable across start and verify: authenticated user, source
  -- challenge row (when present), then customer row. The IP lock serialises
  -- per-IP rate accounting across different authenticated users.
  perform pg_advisory_xact_lock(hashtextextended('madhouse-member-link:'||p_user_id::text,0));
  perform pg_advisory_xact_lock(hashtextextended('madhouse-member-link-ip:'||p_ip_digest,0));
  delete from public.club_madhouse_member_link_recovery where created_at<now()-interval '30 days' and state<>'staff_review';
  if (select count(*) from public.club_madhouse_member_link_recovery r where r.user_id=p_user_id and r.created_at>now()-interval '15 minutes')>=5
     or (select count(*) from public.club_madhouse_member_link_recovery r where r.ip_digest=p_ip_digest and r.created_at>now()-interval '15 minutes')>=20
     or exists(select 1 from public.club_madhouse_member_link_recovery r where r.user_id=p_user_id and r.email_digest=p_email_digest and r.created_at>now()-interval '60 seconds') then
    return jsonb_build_object('should_send',false);
  end if;
  update public.club_madhouse_member_link_recovery set state='expired' where user_id=p_user_id and state='pending';
  select count(*) into v_count from public.club_customers c
   where c.organisation_id=v_org and lower(btrim(c.email))=v_email
     and exists(select 1 from public.club_membership_holders h where h.organisation_id=c.organisation_id and h.customer_id=c.id);
  if v_count=1 then
    select c.* into v_customer from public.club_customers c where c.organisation_id=v_org and lower(btrim(c.email))=v_email
      and exists(select 1 from public.club_membership_holders h where h.organisation_id=c.organisation_id and h.customer_id=c.id) for update;
    if v_customer.user_id=p_user_id then
      insert into public.club_madhouse_member_link_recovery(organisation_id,user_id,original_email,email_digest,ip_digest,state,expires_at)
        values(v_org,p_user_id,v_email,p_email_digest,p_ip_digest,'closed',now());
      return jsonb_build_object('should_send',false);
    end if;
    if v_customer.user_id is not null
       or exists(select 1 from public.club_customers other where other.organisation_id=v_org and other.user_id=p_user_id and other.id<>v_customer.id)
       or public.club_imported_member_email_is_ambiguous(v_org,v_customer.id,v_email)
       or exists(select 1 from public.club_membership_holders h join public.club_membership_holders same_person
          on same_person.membership_id=h.membership_id and same_person.organisation_id=h.organisation_id and same_person.user_id=p_user_id
          where h.organisation_id=v_org and h.customer_id=v_customer.id) then
      v_state:='staff_review';
    else
      v_state:='pending';
    end if;
    insert into public.club_madhouse_member_link_recovery(organisation_id,user_id,customer_id,original_email,email_digest,ip_digest,code_digest,state,expires_at)
    values(v_org,p_user_id,case when v_state='pending' then v_customer.id else null end,v_email,p_email_digest,p_ip_digest,
      case when v_state='pending' then p_code_digest else null end,v_state,case when v_state='pending' then now()+interval '10 minutes' else now() end)
    returning id into v_id;
    return jsonb_build_object('should_send',v_state='pending','challenge_id',case when v_state='pending' then v_id else null end);
  elsif v_count>1 then
    insert into public.club_madhouse_member_link_recovery(organisation_id,user_id,original_email,email_digest,ip_digest,state,expires_at)
      values(v_org,p_user_id,v_email,p_email_digest,p_ip_digest,'staff_review',now());
  else
    -- Keep unsuccessful/unmatched valid lookups in the private attempt ledger
    -- so they count toward both account and source-IP limits without revealing
    -- whether a membership email exists. No code is generated or delivered.
    insert into public.club_madhouse_member_link_recovery(organisation_id,user_id,original_email,email_digest,ip_digest,state,expires_at)
      values(v_org,p_user_id,v_email,p_email_digest,p_ip_digest,'closed',now());
  end if;
  return jsonb_build_object('should_send',false);
end; $$;

create or replace function public.club_fail_madhouse_member_link_recovery(p_challenge_id uuid)
returns boolean language plpgsql security definer set search_path=pg_catalog,public as $$
begin
  if coalesce(auth.role(),'')<>'service_role' then raise exception 'Service access required' using errcode='42501'; end if;
  update public.club_madhouse_member_link_recovery set state='delivery_failed',code_digest=null where id=p_challenge_id and state='pending';
  return found;
end; $$;

create or replace function public.club_verify_madhouse_member_link_recovery(p_user_id uuid,p_email_digest text,p_code_digest text)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare
  r public.club_madhouse_member_link_recovery%rowtype; c public.club_customers%rowtype; h record; e public.club_product_entitlements%rowtype;
  v_verified timestamptz; v_email text; actor_role text;
begin
  if coalesce(auth.role(),'')<>'service_role' then raise exception 'Service access required' using errcode='42501'; end if;
  if p_user_id is null or p_email_digest !~ '^[a-f0-9]{64}$' or p_code_digest !~ '^[a-f0-9]{64}$' then return jsonb_build_object('state','not_verified'); end if;
  -- Match club_begin_madhouse_member_link_recovery's lock order. Taking the
  -- same user lock before the pending challenge and customer rows prevents a
  -- start-vs-verify deadlock and serialises simultaneous claims for this user.
  perform pg_advisory_xact_lock(hashtextextended('madhouse-member-link:'||p_user_id::text,0));
  select * into r from public.club_madhouse_member_link_recovery x where x.user_id=p_user_id and x.email_digest=p_email_digest
    and x.state='pending' and x.expires_at>now() order by x.created_at desc limit 1 for update;
  if not found then return jsonb_build_object('state','not_verified'); end if;
  if r.attempts>=5 then update public.club_madhouse_member_link_recovery set state='expired',code_digest=null where id=r.id; return jsonb_build_object('state','not_verified'); end if;
  if r.code_digest is distinct from p_code_digest then
    update public.club_madhouse_member_link_recovery set attempts=attempts+1,
      state=case when attempts+1>=5 then 'expired' else state end,
      code_digest=case when attempts+1>=5 then null else code_digest end where id=r.id;
    return jsonb_build_object('state','not_verified');
  end if;
  select lower(btrim(email)),email_confirmed_at into v_email,v_verified from auth.users where id=p_user_id;
  if v_verified is null or v_email is null then return jsonb_build_object('state','not_verified'); end if;
  select * into c from public.club_customers where id=r.customer_id and organisation_id=r.organisation_id for update;
  if not found or lower(btrim(c.email))<>r.original_email then
    update public.club_madhouse_member_link_recovery set state='staff_review',code_digest=null where id=r.id;
    return jsonb_build_object('state','staff_review');
  end if;
  if c.user_id=p_user_id then
    update public.club_madhouse_member_link_recovery set state='linked',consumed_at=now(),code_digest=null where id=r.id;
    return jsonb_build_object('state','linked');
  end if;
  if c.user_id is not null
     or exists(select 1 from public.club_customers other where other.organisation_id=r.organisation_id and other.user_id=p_user_id and other.id<>c.id)
     or public.club_imported_member_email_is_ambiguous(r.organisation_id,c.id,r.original_email)
     or exists(select 1 from public.club_membership_holders existing_holder join public.club_membership_holders same_person
        on same_person.membership_id=existing_holder.membership_id and same_person.organisation_id=existing_holder.organisation_id and same_person.user_id=p_user_id
        where existing_holder.organisation_id=r.organisation_id and existing_holder.customer_id=c.id) then
    update public.club_madhouse_member_link_recovery set state='staff_review',code_digest=null where id=r.id;
    return jsonb_build_object('state','staff_review');
  end if;
  -- The user lock was acquired before the challenge and customer row locks.
  -- The customer row is now locked and identity ownership is rechecked from
  -- its current version above before any link changes are made.
  insert into public.club_members(organisation_id,user_id,role,active) values(r.organisation_id,p_user_id,'member',true) on conflict(organisation_id,user_id) do nothing;
  update public.club_customers set user_id=p_user_id,updated_at=now() where id=c.id;
  for h in select holder.membership_id,m.product_id,m.starts_at,m.ends_at,m.source,m.organisation_id
      from public.club_membership_holders holder join public.club_memberships m on m.id=holder.membership_id and m.organisation_id=holder.organisation_id
      where holder.organisation_id=r.organisation_id and holder.customer_id=c.id order by holder.membership_id for update of holder loop
    update public.club_membership_holders set user_id=p_user_id,customer_id=null where organisation_id=r.organisation_id and membership_id=h.membership_id and customer_id=c.id;
    for e in select entitlement.* from public.club_product_entitlements entitlement where entitlement.product_id=h.product_id loop
      insert into public.club_entitlement_grants(user_id,organisation_id,membership_id,entitlement_key,scope,location_ids,
        allowance_quantity,allowance_period,discount_percent,discount_period,discount_max_uses,starts_at,ends_at,source)
      select p_user_id,r.organisation_id,h.membership_id,e.entitlement_key,e.scope,coalesce(e.location_ids,'{}'),
        e.allowance_quantity,e.allowance_period,e.discount_percent,e.discount_period,e.discount_max_uses,h.starts_at,h.ends_at,h.source
      where not exists(select 1 from public.club_entitlement_grants g where g.membership_id=h.membership_id and g.user_id=p_user_id and g.entitlement_key=e.entitlement_key);
    end loop;
  end loop;
  select role into actor_role from public.club_members where organisation_id=r.organisation_id and user_id=p_user_id;
  insert into public.club_audit_events(organisation_id,actor_user_id,actor_role,action,target_type,target_id,metadata)
    values(r.organisation_id,p_user_id,actor_role,'member.account_self_claimed','customer',c.id,
      jsonb_build_object('match','verified_original_email_recovery','challenge_id',r.id,'auth_email_changed',v_email<>r.original_email));
  update public.club_madhouse_member_link_recovery set state='linked',consumed_at=now(),code_digest=null where id=r.id;
  return jsonb_build_object('state','linked');
end; $$;

create or replace function public.club_list_madhouse_member_link_recovery_reviews(p_organisation_id uuid)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public as $$
begin
  if auth.uid() is null or p_organisation_id is distinct from (select id from public.club_organisations where slug='madhouse-gym')
     or not public.club_capability_allowed(p_organisation_id,auth.uid(),'members.link_account') then raise exception 'Member account-link review is not permitted' using errcode='42501'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('id',r.id,'user_id',r.user_id,'account_email',u.email,'original_email',r.original_email,
      'customer_id',r.customer_id,'requested_at',r.created_at,'state',r.state)
      order by r.created_at desc)
    from public.club_madhouse_member_link_recovery r join auth.users u on u.id=r.user_id
    where r.organisation_id=p_organisation_id and r.state='staff_review' and r.reviewed_at is null),'[]'::jsonb);
end; $$;

create or replace function public.club_resolve_madhouse_member_link_review(p_organisation_id uuid,p_request_id uuid,p_reason text)
returns boolean language plpgsql security definer set search_path=pg_catalog,public as $$
declare r public.club_madhouse_member_link_recovery%rowtype; actor_role text;
begin
  if auth.uid() is null or p_organisation_id is distinct from (select id from public.club_organisations where slug='madhouse-gym')
     or not public.club_capability_allowed(p_organisation_id,auth.uid(),'members.link_account') then raise exception 'Member account-link review is not permitted' using errcode='42501'; end if;
  if length(btrim(coalesce(p_reason,'')))<8 or length(p_reason)>500 then raise exception 'A review resolution reason is required' using errcode='22023'; end if;
  select * into r from public.club_madhouse_member_link_recovery where id=p_request_id and organisation_id=p_organisation_id and state='staff_review' and reviewed_at is null for update;
  if not found then raise exception 'Review request is no longer open' using errcode='P0002'; end if;
  select role into actor_role from public.club_members where organisation_id=p_organisation_id and user_id=auth.uid() and active;
  update public.club_madhouse_member_link_recovery set reviewed_by=auth.uid(),reviewed_at=now(),review_reason=btrim(p_reason),state='closed' where id=r.id;
  insert into public.club_audit_events(organisation_id,actor_user_id,actor_role,action,target_type,target_id,reason,metadata)
    values(p_organisation_id,auth.uid(),actor_role,'member.account_link_review_resolved','member_link_recovery',r.id,btrim(p_reason),jsonb_build_object('customer_id',r.customer_id,'target_user_id',r.user_id));
  return true;
end; $$;

revoke all on function public.club_begin_madhouse_member_link_recovery(uuid,text,text,text,text) from public,anon,authenticated;
revoke all on function public.club_fail_madhouse_member_link_recovery(uuid) from public,anon,authenticated;
revoke all on function public.club_verify_madhouse_member_link_recovery(uuid,text,text) from public,anon,authenticated;
grant execute on function public.club_begin_madhouse_member_link_recovery(uuid,text,text,text,text) to service_role;
grant execute on function public.club_fail_madhouse_member_link_recovery(uuid) to service_role;
grant execute on function public.club_verify_madhouse_member_link_recovery(uuid,text,text) to service_role;
revoke all on function public.club_list_madhouse_member_link_recovery_reviews(uuid) from public,anon;
revoke all on function public.club_resolve_madhouse_member_link_review(uuid,uuid,text) from public,anon;
grant execute on function public.club_list_madhouse_member_link_recovery_reviews(uuid) to authenticated;
grant execute on function public.club_resolve_madhouse_member_link_review(uuid,uuid,text) to authenticated;

do $postflight$
begin
  if has_table_privilege('authenticated','public.club_madhouse_member_link_recovery','select')
     or has_table_privilege('service_role','public.club_madhouse_member_link_recovery','select')
     or has_function_privilege('authenticated','public.club_begin_madhouse_member_link_recovery(uuid,text,text,text,text)','execute')
     or not has_function_privilege('service_role','public.club_begin_madhouse_member_link_recovery(uuid,text,text,text,text)','execute')
     or has_function_privilege('anon','public.club_verify_madhouse_member_link_recovery(uuid,text,text)','execute')
     or not has_function_privilege('service_role','public.club_verify_madhouse_member_link_recovery(uuid,text,text)','execute')
     or not has_function_privilege('authenticated','public.club_list_madhouse_member_link_recovery_reviews(uuid)','execute') then
    raise exception 'Madhouse member account-link recovery privileges are not restricted';
  end if;
end;
$postflight$;

commit;
