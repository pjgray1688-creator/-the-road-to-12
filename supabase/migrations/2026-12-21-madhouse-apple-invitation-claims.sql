-- A valid single-use invitation proves control of its delivered Madhouse
-- address. Combined with a verified Apple/R12 session and an exact invited
-- customer-name match, it permits the canonical claim without replacing the
-- customer's original contact email. Household/shared-email safeguards remain.
begin;
create table if not exists public.club_madhouse_invitation_claim_proofs (
  invitation_id uuid primary key references public.club_madhouse_member_activation_invitations(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  customer_id uuid not null references public.club_customers(id) on delete cascade,
  expires_at timestamptz not null
);
alter table public.club_madhouse_invitation_claim_proofs enable row level security;
revoke all on public.club_madhouse_invitation_claim_proofs from public,anon,authenticated,service_role;

do $preflight$
begin
  if to_regprocedure('public.club_claim_existing_member(uuid,uuid)') is null
     or to_regprocedure('public.club_redeem_madhouse_member_activation_invitation(uuid,text)') is null
     or to_regprocedure('public.club_imported_member_email_is_ambiguous(uuid,uuid,text)') is null then
    raise exception 'Invitation claim prerequisites are missing';
  end if;
end;
$preflight$;

-- Preserve the claimant's account-conflict, household, entitlement and audit
-- behaviour. A contact-email mismatch is accepted only while the validated
-- invitation redemption holds a transaction-local proof row for this exact
-- authenticated user and customer.
create or replace function public.club_claim_existing_member(p_organisation_id uuid,p_customer_id uuid)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_email text; v_verified timestamptz; v_count integer; c public.club_customers%rowtype;
  h record; actor_role text; v_local text; v_domain text; v_invitation_proof boolean;
begin
  select lower(btrim(email)),email_confirmed_at into v_email,v_verified from auth.users where id=auth.uid();
  if auth.uid() is null or v_verified is null or v_email is null then raise exception 'Verified account required' using errcode='42501'; end if;
  v_local:=split_part(v_email,'@',1); v_domain:=split_part(v_email,'@',2);
  if v_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
     or v_domain in ('example.com','example.net','example.org','invalid','localhost')
     or v_local in ('admin','family','info','membership','noreply','no-reply','shared','test','unknown','placeholder')
     or v_local like '%placeholder%' then raise exception 'This email needs staff identity verification' using errcode='42501'; end if;
  select exists(select 1 from public.club_madhouse_invitation_claim_proofs proof
    join public.club_madhouse_member_activation_invitations invite on invite.id=proof.invitation_id
    where proof.user_id=auth.uid() and proof.customer_id=p_customer_id and proof.expires_at>now()
      and invite.customer_id=p_customer_id and invite.organisation_id=p_organisation_id
      and invite.status in ('queued','sent') and invite.expires_at>now()) into v_invitation_proof;
  select count(*) into v_count from public.club_customers where organisation_id=p_organisation_id and lower(btrim(email))=v_email;
  if v_count<>1 and not v_invitation_proof then raise exception 'Member record is missing or ambiguous' using errcode='42501'; end if;
  select * into c from public.club_customers where id=p_customer_id and organisation_id=p_organisation_id
    and user_id is null and (lower(btrim(email))=v_email or v_invitation_proof) for update;
  if not found then raise exception 'Member record does not match this account' using errcode='42501'; end if;
  if exists(select 1 from public.club_member_import_identities i where i.organisation_id=p_organisation_id
    and i.customer_id=c.id and i.source_system='clubmanager'
    and public.club_imported_member_email_is_ambiguous(p_organisation_id,c.id,c.email)) then
    raise exception 'Shared or ambiguous legacy identity requires staff verification' using errcode='42501';
  end if;
  if exists(select 1 from public.club_customers where organisation_id=p_organisation_id and user_id=auth.uid() and id<>c.id) then
    raise exception 'Account is already linked to another member' using errcode='23505'; end if;
  insert into public.club_members(organisation_id,user_id,role,active) values(p_organisation_id,auth.uid(),'member',true)
    on conflict(organisation_id,user_id) do nothing;
  update public.club_customers set user_id=auth.uid(),updated_at=now() where id=c.id returning * into c;
  for h in select m.*,p.id product_id from public.club_membership_holders holder
    join public.club_memberships m on m.id=holder.membership_id and m.organisation_id=holder.organisation_id
    join public.club_products p on p.id=m.product_id and p.organisation_id=m.organisation_id
    where holder.organisation_id=p_organisation_id and holder.customer_id=c.id loop
    if exists(select 1 from public.club_membership_holders where membership_id=h.id and user_id=auth.uid()) then
      delete from public.club_membership_holders where membership_id=h.id and customer_id=c.id;
    else update public.club_membership_holders set user_id=auth.uid(),customer_id=null
      where membership_id=h.id and customer_id=c.id; end if;
    if not c.acceptance_test then
      insert into public.club_entitlement_grants(user_id,organisation_id,membership_id,entitlement_key,scope,location_ids,
        allowance_quantity,allowance_period,discount_percent,discount_period,discount_max_uses,starts_at,ends_at,source)
      select auth.uid(),h.organisation_id,h.id,entitlement.entitlement_key,entitlement.scope,coalesce(entitlement.location_ids,'{}'),entitlement.allowance_quantity,
        entitlement.allowance_period,entitlement.discount_percent,entitlement.discount_period,entitlement.discount_max_uses,h.starts_at,h.ends_at,h.source
      from public.club_product_entitlements entitlement where entitlement.product_id=h.product_id and entitlement.organisation_id=p_organisation_id
        and not exists(select 1 from public.club_entitlement_grants g where g.membership_id=h.id
          and g.user_id=auth.uid() and g.entitlement_key=entitlement.entitlement_key);
    end if;
  end loop;
  select role into actor_role from public.club_members where organisation_id=p_organisation_id and user_id=auth.uid();
  insert into public.club_audit_events(organisation_id,actor_user_id,actor_role,action,target_type,target_id,metadata)
    values(p_organisation_id,auth.uid(),actor_role,'member.account_self_claimed','customer',c.id,
      jsonb_build_object('match',case when v_invitation_proof then 'verified_invitation_and_name' else 'verified_email' end,
        'invitation_id',(select invitation_id from public.club_madhouse_invitation_claim_proofs where user_id=auth.uid() and customer_id=c.id limit 1),
        'acceptance_test',c.acceptance_test));
  return jsonb_build_object('customer_id',c.id,'status','linked','acceptance_test',c.acceptance_test);
end; $$;
revoke all on function public.club_claim_existing_member(uuid,uuid) from public,anon;
grant execute on function public.club_claim_existing_member(uuid,uuid) to authenticated;

create or replace function public.club_redeem_madhouse_member_activation_invitation(p_invitation_id uuid,p_token_hash text)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare i public.club_madhouse_member_activation_invitations%rowtype; c public.club_customers%rowtype;
  v_email text; v_verified timestamptz; v_state text; v_role text; v_name text; v_meta jsonb;
begin
  if auth.uid() is null then raise exception 'Sign in to activate your membership' using errcode='42501'; end if;
  select lower(btrim(email)),email_confirmed_at,raw_user_meta_data into v_email,v_verified,v_meta from auth.users where id=auth.uid();
  if v_verified is null or v_email is null then raise exception 'Confirm your R12 email before activation' using errcode='42501'; end if;
  select * into i from public.club_madhouse_member_activation_invitations where id=p_invitation_id
    and organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb' for update;
  if not found then return jsonb_build_object('state','not_accepted'); end if;
  if i.status='redeemed' and i.redeemed_by=auth.uid() then return jsonb_build_object('state','already_linked'); end if;
  if i.status not in ('queued','sent') or i.expires_at<=now() or coalesce(p_token_hash,'') !~ '^[0-9a-f]{64}$'
    or i.token_hash is distinct from lower(p_token_hash) then return jsonb_build_object('state','not_accepted'); end if;
  select * into c from public.club_customers where id=i.customer_id and organisation_id=i.organisation_id for update;
  if not found or lower(btrim(coalesce(c.email,'')))<>i.invited_email then
    update public.club_madhouse_member_activation_invitations set status='exception',failure_code='identity_changed',updated_at=now() where id=i.id;
    return jsonb_build_object('state','staff_verification_required');
  end if;
  if c.user_id=auth.uid() then
    update public.club_madhouse_member_activation_invitations set status='redeemed',redeemed_by=auth.uid(),redeemed_at=now(),updated_at=now(),failure_code=null where id=i.id;
    return jsonb_build_object('state','already_linked','customer_id',c.id);
  elsif c.user_id is not null or exists(select 1 from public.club_customers other
    where other.organisation_id=i.organisation_id and other.user_id=auth.uid() and other.id<>c.id) then
    update public.club_madhouse_member_activation_invitations set status='exception',failure_code='identity_changed',updated_at=now() where id=i.id;
    return jsonb_build_object('state','staff_verification_required');
  end if;
  if v_email<>i.invited_email then
    v_name:=coalesce(nullif(btrim(concat_ws(' ',nullif(btrim(coalesce(v_meta->>'first_name','')),''),nullif(btrim(coalesce(v_meta->>'last_name','')),''))),''),
      nullif(btrim(coalesce(v_meta->>'full_name',v_meta->>'name','')),''));
    if v_name is null or lower(regexp_replace(btrim(v_name),'\s+',' ','g'))<>lower(regexp_replace(btrim(coalesce(c.display_name,'')),'\s+',' ','g')) then
      return jsonb_build_object('state','staff_verification_required');
    end if;
    v_state:=public.club_madhouse_member_activation_candidate_state(c.id);
    if v_state<>'eligible' then return jsonb_build_object('state','staff_verification_required'); end if;
    insert into public.club_madhouse_invitation_claim_proofs(invitation_id,user_id,customer_id,expires_at)
      values(i.id,auth.uid(),c.id,least(i.expires_at,now()+interval '2 minutes'))
      on conflict(invitation_id) do update set user_id=excluded.user_id,customer_id=excluded.customer_id,expires_at=excluded.expires_at;
    begin
      perform public.club_claim_existing_member(i.organisation_id,c.id);
    exception when unique_violation or insufficient_privilege then
      delete from public.club_madhouse_invitation_claim_proofs where invitation_id=i.id;
      update public.club_madhouse_member_activation_invitations set status='exception',failure_code='claim_requires_review',updated_at=now() where id=i.id;
      return jsonb_build_object('state','staff_verification_required');
    end;
    delete from public.club_madhouse_invitation_claim_proofs where invitation_id=i.id;
  else
    v_state:=public.club_madhouse_member_activation_candidate_state(c.id);
    if v_state<>'eligible' then
      update public.club_madhouse_member_activation_invitations set status='exception',failure_code=left(v_state,80),updated_at=now() where id=i.id;
      return jsonb_build_object('state','staff_verification_required');
    end if;
    begin
      perform public.club_claim_existing_member(i.organisation_id,c.id);
    exception when unique_violation or insufficient_privilege then
      update public.club_madhouse_member_activation_invitations set status='exception',failure_code='claim_requires_review',updated_at=now() where id=i.id;
      return jsonb_build_object('state','staff_verification_required');
    end;
  end if;
  select role into v_role from public.club_members where organisation_id=i.organisation_id and user_id=auth.uid() and active;
  update public.club_madhouse_member_activation_invitations set status='redeemed',redeemed_by=auth.uid(),redeemed_at=now(),updated_at=now(),failure_code=null where id=i.id;
  insert into public.club_audit_events(organisation_id,actor_user_id,actor_role,action,target_type,target_id,metadata)
    values(i.organisation_id,auth.uid(),v_role,'member.activation_invitation_redeemed','customer',c.id,
      jsonb_build_object('invitation_id',i.id,'verified_auth_email_matches_invitation',v_email=i.invited_email));
  return jsonb_build_object('state','linked','customer_id',c.id);
end; $$;
revoke all on function public.club_redeem_madhouse_member_activation_invitation(uuid,text) from public,anon;
grant execute on function public.club_redeem_madhouse_member_activation_invitation(uuid,text) to authenticated;

do $postflight$
begin
  if has_table_privilege('authenticated','public.club_madhouse_invitation_claim_proofs','select')
     or has_table_privilege('anon','public.club_madhouse_invitation_claim_proofs','select')
     or not has_function_privilege('authenticated','public.club_redeem_madhouse_member_activation_invitation(uuid,text)','execute')
     or has_function_privilege('anon','public.club_redeem_madhouse_member_activation_invitation(uuid,text)','execute')
     or position('verified_invitation_and_name' in pg_get_functiondef('public.club_claim_existing_member(uuid,uuid)'::regprocedure))=0
     or position('i.token_hash is distinct from lower(p_token_hash)' in pg_get_functiondef('public.club_redeem_madhouse_member_activation_invitation(uuid,text)'::regprocedure))=0
     or position('v_name is null' in pg_get_functiondef('public.club_redeem_madhouse_member_activation_invitation(uuid,text)'::regprocedure))=0
     or position('club_imported_member_email_is_ambiguous' in pg_get_functiondef('public.club_claim_existing_member(uuid,uuid)'::regprocedure))=0
     or position('e record' in pg_get_functiondef('public.club_claim_existing_member(uuid,uuid)'::regprocedure))>0
     or position('club_product_entitlements entitlement' in pg_get_functiondef('public.club_claim_existing_member(uuid,uuid)'::regprocedure))=0 then
    raise exception 'Apple invitation claim postflight failed';
  end if;
end;
$postflight$;
commit;
