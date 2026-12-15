-- Synthetic Madhouse acceptance memberships can be linked without minting
-- permanent door credentials. Genuine member/staff access remains unchanged.
begin;

do $preflight$
begin
  if to_regclass('public.club_madhouse_acceptance_control') is null
     or to_regclass('public.club_madhouse_acceptance_recipients') is null
     or to_regclass('public.club_customers') is null
     or to_regclass('public.club_memberships') is null
     or to_regclass('public.club_membership_holders') is null
     or to_regclass('public.club_access_credentials') is null
     or to_regprocedure('public.club_ensure_person_access_credentials(uuid,uuid)') is null
     or to_regprocedure('public.club_refresh_customer_access_projection(uuid,uuid)') is null
     or to_regprocedure('public.club_refresh_grant_access_projection()') is null
     or to_regprocedure('public.club_get_my_access_pass(uuid)') is null
     or to_regprocedure('public.club_madhouse_member_activation_candidate_state(uuid)') is null
     or to_regprocedure('public.club_guard_madhouse_acceptance_invitation()') is null
     or to_regprocedure('public.club_get_madhouse_member_activation_delivery_context(uuid)') is null
     or position('club_ensure_person_access_credentials' in pg_get_functiondef('public.club_refresh_holder_access_projection()'::regprocedure))=0 then
    raise exception 'Controlled acceptance or installed access prerequisites are missing';
  end if;
  if exists (
    select 1 from public.club_access_credentials access
    join public.club_customers customer on customer.id=access.customer_id and customer.organisation_id=access.organisation_id
    where customer.organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'
      and customer.acceptance_test and access.permanent
      and access.credential_type in ('pin','qr')
  ) then raise exception 'Existing synthetic members already have permanent PIN/QR credentials; reconcile before applying guard'; end if;
end;
$preflight$;

-- Keep the invite table restricted to the two approved OTP recipients.
update public.club_madhouse_acceptance_recipients
set active=(email in ('testing@r12.live','testing2@r12.live'))
where organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb';
do $allowlist$
begin
  if (select count(*) from public.club_madhouse_acceptance_recipients where organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb' and active)<>2
     or not exists(select 1 from public.club_madhouse_acceptance_recipients where organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb' and email='testing@r12.live' and active)
     or not exists(select 1 from public.club_madhouse_acceptance_recipients where organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb' and email='testing2@r12.live' and active)
     or exists(select 1 from public.club_madhouse_acceptance_recipients where organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb' and email='testing3@r12.live' and active) then
    raise exception 'Could not establish the exact two-recipient acceptance allowlist';
  end if;
end;
$allowlist$;

-- Acceptance-only restriction wins even if a campaign flag is mistakenly true.
create or replace function public.club_guard_madhouse_acceptance_invitation()
returns trigger language plpgsql security definer set search_path=pg_catalog,public as $$
declare controlled boolean; campaign boolean; is_synthetic boolean;
begin
  if new.organisation_id<>'fa44592a-1593-4ad3-a621-63a4a4bcbceb' then return new; end if;
  select enabled,campaign_enabled into controlled,campaign from public.club_madhouse_acceptance_control where organisation_id=new.organisation_id;
  if coalesce(controlled,false) then
    select c.acceptance_test into is_synthetic from public.club_customers c
    where c.id=new.customer_id and c.organisation_id=new.organisation_id
      and lower(btrim(coalesce(c.email,'')))=lower(btrim(new.invited_email))
      and exists(select 1 from public.club_madhouse_acceptance_recipients r
        where r.organisation_id=new.organisation_id and r.active and r.email=lower(btrim(new.invited_email)));
    if not coalesce(is_synthetic,false) then raise exception 'Acceptance mode permits only the two approved synthetic recipients' using errcode='42501'; end if;
    return new;
  end if;
  if coalesce(campaign,false) then return new; end if;
  raise exception 'Madhouse invitations are disabled outside the approved test window' using errcode='42501';
end;
$$;
revoke all on function public.club_guard_madhouse_acceptance_invitation() from public,anon,authenticated;

-- Delivery independently enforces the same exact synthetic-recipient policy.
create or replace function public.club_get_madhouse_member_activation_delivery_context(p_invitation_id uuid)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare i public.club_madhouse_member_activation_invitations%rowtype;
  c public.club_customers%rowtype; o public.club_organisations%rowtype;
  v_state text; v_acceptance_only boolean:=false; v_campaign boolean:=false;
begin
  if auth.role()<>'service_role' then raise exception 'Service access required' using errcode='42501'; end if;
  select enabled,campaign_enabled into v_acceptance_only,v_campaign from public.club_madhouse_acceptance_control
    where organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb';
  select * into i from public.club_madhouse_member_activation_invitations
    where id=p_invitation_id and organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb' for update;
  if not found or i.status<>'queued' then return null; end if;
  if i.expires_at<=now() then
    update public.club_madhouse_member_activation_invitations set status='expired',updated_at=now() where id=i.id;
    return null;
  end if;
  select * into c from public.club_customers where id=i.customer_id and organisation_id=i.organisation_id;
  if not found or lower(btrim(coalesce(c.email,'')))<>i.invited_email then
    update public.club_madhouse_member_activation_invitations set status='exception',failure_code='identity_changed',updated_at=now() where id=i.id;
    return null;
  end if;
  if coalesce(v_acceptance_only,false) then
    if not c.acceptance_test or not exists(
      select 1 from public.club_madhouse_acceptance_recipients r
      where r.organisation_id=i.organisation_id and r.active and r.email=i.invited_email
        and r.email in ('testing@r12.live','testing2@r12.live')
    ) then
      update public.club_madhouse_member_activation_invitations set status='exception',failure_code='acceptance_recipient_blocked',updated_at=now() where id=i.id;
      return null;
    end if;
  elsif not coalesce(v_campaign,false) then
    update public.club_madhouse_member_activation_invitations set status='exception',failure_code='invitation_delivery_disabled',updated_at=now() where id=i.id;
    return null;
  end if;
  v_state:=public.club_madhouse_member_activation_candidate_state(c.id);
  if v_state<>'eligible' then
    update public.club_madhouse_member_activation_invitations set status='exception',failure_code='eligibility_changed',updated_at=now() where id=i.id;
    return null;
  end if;
  select * into o from public.club_organisations where id=i.organisation_id and active;
  if not found then return null; end if;
  return jsonb_build_object('invitation_id',i.id,'token_hash',i.token_hash,'expires_at',i.expires_at,
    'recipient_email',i.invited_email,'name',c.display_name,'organisation_name',o.name,'acceptance_test',c.acceptance_test);
end;
$$;
revoke all on function public.club_get_madhouse_member_activation_delivery_context(uuid) from public,anon,authenticated;
grant execute on function public.club_get_madhouse_member_activation_delivery_context(uuid) to service_role;

-- Synthetic classification/status are immutable to ordinary authenticated users.
-- Existing staff with membership-assignment authority and service SQL remain able
-- to administer records; unauthorised member sessions cannot change status.
create or replace function public.club_guard_madhouse_acceptance_membership()
returns trigger language plpgsql security definer set search_path=pg_catalog,public as $$
declare controlled boolean;
begin
  if new.organisation_id<>'fa44592a-1593-4ad3-a621-63a4a4bcbceb' then
    if new.acceptance_test then raise exception 'Acceptance test memberships are Madhouse-only' using errcode='42501'; end if;
    return new;
  end if;
  select enabled into controlled from public.club_madhouse_acceptance_control where organisation_id=new.organisation_id;
  if new.acceptance_test and not coalesce(controlled,false) then raise exception 'Synthetic acceptance memberships require the restricted test window' using errcode='42501'; end if;
  if new.acceptance_test and auth.role()='anon' then raise exception 'Anonymous users cannot create synthetic memberships' using errcode='42501'; end if;
  if new.acceptance_test and auth.role()='authenticated' and (auth.uid() is null or not public.club_capability_allowed(new.organisation_id,auth.uid(),'memberships.assign')) then
    raise exception 'Synthetic membership creation requires membership assignment authority' using errcode='42501';
  end if;
  if tg_op='UPDATE' and (new.acceptance_test is distinct from old.acceptance_test or new.status is distinct from old.status)
     and auth.uid() is not null and auth.role()<>'service_role'
     and not public.club_capability_allowed(new.organisation_id,auth.uid(),'memberships.assign') then
    raise exception 'Synthetic membership status is restricted to authorised membership staff' using errcode='42501';
  end if;
  if tg_op='UPDATE' and old.acceptance_test and not new.acceptance_test then raise exception 'Acceptance test classification cannot be removed' using errcode='42501'; end if;
  return new;
end;
$$;
revoke all on function public.club_guard_madhouse_acceptance_membership() from public,anon,authenticated;
drop trigger if exists club_guard_madhouse_acceptance_membership on public.club_memberships;
create trigger club_guard_madhouse_acceptance_membership before insert or update of organisation_id,acceptance_test,status
on public.club_memberships for each row execute function public.club_guard_madhouse_acceptance_membership();

create or replace function public.club_guard_madhouse_acceptance_classification()
returns trigger language plpgsql security definer set search_path=pg_catalog,public as $$
begin
  if new.acceptance_test and auth.role()='anon' then
    raise exception 'Anonymous users cannot classify acceptance identities' using errcode='42501';
  end if;
  if auth.role()='authenticated' and (tg_op='INSERT' or new.acceptance_test is distinct from old.acceptance_test)
     and (auth.uid() is null or not public.club_capability_allowed(new.organisation_id,auth.uid(),'memberships.assign')) then
    raise exception 'Synthetic customer classification is restricted to authorised membership staff' using errcode='42501';
  end if;
  return new;
end;
$$;
revoke all on function public.club_guard_madhouse_acceptance_classification() from public,anon,authenticated;
drop trigger if exists club_guard_madhouse_acceptance_classification on public.club_customers;
create trigger club_guard_madhouse_acceptance_classification before insert or update of acceptance_test
on public.club_customers for each row execute function public.club_guard_madhouse_acceptance_classification();

-- Keep projection refreshes for synthetic members, but skip permanent PIN/QR minting.
create or replace function public.club_refresh_holder_access_projection()
returns trigger language plpgsql security definer set search_path=pg_catalog,public as $$
declare r record;
begin
  if tg_op<>'DELETE' then
    for r in select distinct c.organisation_id,c.id,c.acceptance_test from public.club_customers c
      where c.organisation_id=new.organisation_id and (c.id=new.customer_id or c.user_id=new.user_id)
    loop
      perform public.club_refresh_customer_access_projection(r.organisation_id,r.id);
      if not coalesce(r.acceptance_test,false) then perform public.club_ensure_person_access_credentials(r.organisation_id,r.id); end if;
    end loop;
  end if;
  if tg_op<>'INSERT' then
    for r in select distinct c.organisation_id,c.id from public.club_customers c
      where c.organisation_id=old.organisation_id and (c.id=old.customer_id or c.user_id=old.user_id)
    loop perform public.club_refresh_customer_access_projection(r.organisation_id,r.id); end loop;
  end if;
  return coalesce(new,old);
end;
$$;
revoke all on function public.club_refresh_holder_access_projection() from public,anon,authenticated;

-- Linking a verified synthetic account may create a user-scoped gym entitlement.
-- Refresh its projection normally, but never call the permanent credential issuer.
create or replace function public.club_refresh_grant_access_projection()
returns trigger language plpgsql security definer set search_path=pg_catalog,public as $$
declare r record;
begin
  if tg_op<>'DELETE' and new.entitlement_key='gym_access' then
    for r in select c.organisation_id,c.id,c.acceptance_test from public.club_customers c
      where c.organisation_id=new.organisation_id and c.user_id=new.user_id
    loop
      perform public.club_refresh_customer_access_projection(r.organisation_id,r.id);
      if not coalesce(r.acceptance_test,false) then perform public.club_ensure_person_access_credentials(r.organisation_id,r.id); end if;
    end loop;
  end if;
  if tg_op<>'INSERT' and old.entitlement_key='gym_access' then
    for r in select c.organisation_id,c.id from public.club_customers c
      where c.organisation_id=old.organisation_id and c.user_id=old.user_id
    loop perform public.club_refresh_customer_access_projection(r.organisation_id,r.id); end loop;
  end if;
  return coalesce(new,old);
end;
$$;
revoke all on function public.club_refresh_grant_access_projection() from public,anon,authenticated;

-- Keep the member access page usable after synthetic account linking while
-- returning its actual access state without generating credential material.
create or replace function public.club_get_my_access_pass(p_organisation_id uuid)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare c public.club_customers%rowtype; credentials jsonb; projection public.club_member_access_projection%rowtype;
begin
  if auth.uid() is null then raise exception 'Authentication required' using errcode='42501'; end if;
  select * into c from public.club_customers where organisation_id=p_organisation_id and user_id=auth.uid();
  if not found then raise exception 'Member identity is unavailable' using errcode='P0002'; end if;
  if c.acceptance_test then credentials:=jsonb_build_object('pin',null,'qrToken',null,'pinCredentialId',null,'qrCredentialId',null);
  else credentials:=public.club_ensure_person_access_credentials(p_organisation_id,c.id); end if;
  select * into projection from public.club_member_access_projection where organisation_id=p_organisation_id and customer_id=c.id;
  if not found then projection:=public.club_refresh_customer_access_projection(p_organisation_id,c.id); end if;
  if projection.access_state='not_started' and projection.valid_from<=now() then projection:=public.club_refresh_customer_access_projection(p_organisation_id,c.id); end if;
  return credentials||jsonb_build_object('customerId',c.id,'displayName',c.display_name,'accessAllowed',not c.acceptance_test and coalesce(projection.access_allowed and (projection.valid_from is null or projection.valid_from<=now()) and (projection.valid_until is null or projection.valid_until>now()),false),'accessState',case when projection.valid_until is not null and projection.valid_until<=now() then 'expired' else projection.access_state end,'reason',case when c.acceptance_test then 'acceptance_test_no_physical_access' when projection.valid_until is not null and projection.valid_until<=now() then 'membership_expired' else projection.reason end,'validFrom',projection.valid_from,'validUntil',projection.valid_until,'graceState',projection.grace_state,'lastRecalculated',projection.recalculated_at);
end;
$$;
revoke all on function public.club_get_my_access_pass(uuid) from public,anon,authenticated;
grant execute on function public.club_get_my_access_pass(uuid) to authenticated;

-- Defense in depth: every path, including explicit staff/pass issuance, is blocked.
create or replace function public.club_reject_synthetic_permanent_access_credential()
returns trigger language plpgsql security definer set search_path=pg_catalog,public as $$
begin
  if new.permanent and new.credential_type in ('pin','qr') and exists(
    select 1 from public.club_customers c where c.id=new.customer_id
      and c.organisation_id=new.organisation_id and c.acceptance_test
  ) then raise exception 'Synthetic acceptance members cannot receive permanent PIN or QR credentials' using errcode='42501'; end if;
  return new;
end;
$$;
revoke all on function public.club_reject_synthetic_permanent_access_credential() from public,anon,authenticated;
drop trigger if exists club_reject_synthetic_permanent_access_credential on public.club_access_credentials;
create trigger club_reject_synthetic_permanent_access_credential
before insert or update of organisation_id,customer_id,credential_type,permanent,status on public.club_access_credentials
for each row execute function public.club_reject_synthetic_permanent_access_credential();

do $postflight$
declare body text;
begin
  select pg_get_functiondef('public.club_refresh_holder_access_projection()'::regprocedure) into body;
  if position('acceptance_test' in body)=0 or position('club_ensure_person_access_credentials' in body)=0
     or position('acceptance_test' in pg_get_functiondef('public.club_refresh_grant_access_projection()'::regprocedure))=0
     or position('if c.acceptance_test' in pg_get_functiondef('public.club_get_my_access_pass(uuid)'::regprocedure))=0
     or not exists(select 1 from pg_trigger where tgrelid='public.club_access_credentials'::regclass
       and tgname='club_reject_synthetic_permanent_access_credential' and not tgisinternal and tgenabled<>'D')
     or not exists(select 1 from pg_trigger where tgrelid='public.club_membership_holders'::regclass
       and tgname='club_holder_access_projection_refresh' and not tgisinternal and tgenabled<>'D')
     or not exists(select 1 from pg_trigger where tgrelid='public.club_entitlement_grants'::regclass
       and tgname='club_grant_access_projection_refresh' and not tgisinternal and tgenabled<>'D') then
    raise exception 'Synthetic access guard postflight failed';
  end if;
  if (select count(*) from public.club_madhouse_acceptance_recipients where organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb' and active)<>2 then
    raise exception 'Acceptance recipient postflight failed';
  end if;
  if exists(select 1 from public.club_access_credentials ac join public.club_customers c
       on c.id=ac.customer_id and c.organisation_id=ac.organisation_id
       where c.organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb' and c.acceptance_test
         and ac.permanent and ac.credential_type in ('pin','qr')) then
    raise exception 'Synthetic acceptance member has a permanent physical-access credential';
  end if;
end;
$postflight$;

commit;
