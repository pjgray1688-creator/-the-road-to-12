-- Controlled, operator-only Madhouse acceptance. Unrestricted invitations remain gated off.
begin;

do $$ begin
  if to_regclass('public.r12_schema_migrations') is null
     or to_regclass('public.club_customers') is null
     or to_regclass('public.club_memberships') is null
     or to_regclass('public.club_membership_holders') is null
     or to_regclass('public.club_entitlement_grants') is null
     or to_regclass('public.club_access_credentials') is null
     or to_regclass('public.club_membership_billing_arrangements') is null
     or to_regclass('public.club_membership_billing_obligations') is null
     or to_regclass('public.club_existing_member_payment_flows') is null
     or to_regclass('public.club_madhouse_member_activation_invitations') is null
     or to_regclass('public.club_member_notification_intents') is null
     or to_regprocedure('public.club_list_member_summaries(uuid)') is null
     or to_regprocedure('public.club_list_unlinked_membership_customers(uuid)') is null
     or to_regprocedure('public.club_preview_madhouse_member_activation_invitations(uuid)') is null
     or to_regprocedure('public.club_claim_existing_member(uuid,uuid)') is null
     or to_regprocedure('public.club_finance_member_counts_secure(uuid)') is null
     or to_regprocedure('public.club_get_madhouse_member_activation_delivery_context(uuid)') is null then
    raise exception 'Madhouse controlled acceptance prerequisites are missing; no changes made';
  end if;
  if exists(select 1 from public.club_madhouse_member_activation_invitations
      where organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'
        and status in ('queued','sent') and expires_at>now())
     or exists(select 1 from public.club_member_notification_intents
      where organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'
        and template_key='madhouse_member_invitation' and state in ('pending','queued','sending')) then
    raise exception 'Outstanding Madhouse invitations must be reconciled before installing acceptance-only gates';
  end if;
end $$;

alter table public.club_customers add column if not exists acceptance_test boolean not null default false;
alter table public.club_memberships add column if not exists acceptance_test boolean not null default false;
comment on column public.club_customers.acceptance_test is 'Synthetic operator acceptance identity. Excluded from ordinary Madhouse member reporting.';
comment on column public.club_memberships.acceptance_test is 'Synthetic operator acceptance membership. Excluded from ordinary membership reporting.';

create table if not exists public.club_madhouse_acceptance_control (
  organisation_id uuid primary key references public.club_organisations(id) on delete cascade,
  enabled boolean not null default false,
  expires_at timestamptz,
  campaign_enabled boolean not null default false,
  changed_at timestamptz not null default now(),
  changed_by uuid references auth.users(id),
  check (organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'),
  check (not enabled or expires_at is not null)
);
create table if not exists public.club_madhouse_acceptance_recipients (
  organisation_id uuid not null references public.club_organisations(id) on delete cascade,
  email text not null,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  primary key (organisation_id,email),
  check (organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'),
  check (email=lower(btrim(email)) and email ~ '^[^[:space:]@<>]+@[^[:space:]@<>]+\.[^[:space:]@<>]+$')
);
alter table public.club_madhouse_acceptance_control enable row level security;
alter table public.club_madhouse_acceptance_recipients enable row level security;
revoke all on public.club_madhouse_acceptance_control,public.club_madhouse_acceptance_recipients from public,anon,authenticated;
grant select,insert,update,delete on public.club_madhouse_acceptance_control,public.club_madhouse_acceptance_recipients to service_role;

insert into public.club_madhouse_acceptance_control(organisation_id,enabled,expires_at)
values('fa44592a-1593-4ad3-a621-63a4a4bcbceb',false,null)
on conflict(organisation_id) do nothing;
insert into public.club_madhouse_acceptance_recipients(organisation_id,email) values
 ('fa44592a-1593-4ad3-a621-63a4a4bcbceb','testing@r12.live'),
 ('fa44592a-1593-4ad3-a621-63a4a4bcbceb','testing2@r12.live')
on conflict(organisation_id,email) do update set active=true;
delete from public.club_madhouse_acceptance_recipients
where organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'
  and email not in ('testing@r12.live','testing2@r12.live');

create or replace function public.club_guard_madhouse_acceptance_customer()
returns trigger language plpgsql security definer set search_path=pg_catalog,public as $$
declare controlled boolean; normalized_email text:=lower(btrim(coalesce(new.email,'')));
begin
  if new.organisation_id<>'fa44592a-1593-4ad3-a621-63a4a4bcbceb' then
    if new.acceptance_test then raise exception 'Acceptance test records are Madhouse-only' using errcode='42501'; end if;
    return new;
  end if;
  select enabled and expires_at>now() into controlled from public.club_madhouse_acceptance_control
    where organisation_id=new.organisation_id;
  if new.acceptance_test and (not coalesce(controlled,false) or not exists(
    select 1 from public.club_madhouse_acceptance_recipients r where r.organisation_id=new.organisation_id
      and r.active and r.email=normalized_email)) then
    raise exception 'Synthetic acceptance identity is not enabled for this exact recipient' using errcode='42501';
  end if;
  if new.acceptance_test and (
    exists(select 1 from public.club_access_credentials a where a.organisation_id=new.organisation_id and a.customer_id=new.id and a.status='active')
    or exists(select 1 from public.club_entitlement_grants g join auth.users u on u.id=g.user_id
      where g.organisation_id=new.organisation_id and g.entitlement_key='gym_access'
        and lower(btrim(u.email))=normalized_email and (g.ends_at is null or g.ends_at>now()))
  ) then
    raise exception 'Acceptance identities cannot inherit an access credential or gym-access grant' using errcode='42501';
  end if;
  if tg_op='UPDATE' and old.acceptance_test and not new.acceptance_test then
    raise exception 'Acceptance test classification cannot be removed' using errcode='42501';
  end if;
  if coalesce(controlled,false) and new.acceptance_test and not exists(
    select 1 from public.club_madhouse_acceptance_recipients r where r.organisation_id=new.organisation_id
      and r.active and r.email=normalized_email) then
    raise exception 'Acceptance mode permits only the approved test recipients' using errcode='42501';
  end if;
  return new;
end; $$;
revoke all on function public.club_guard_madhouse_acceptance_customer() from public,anon,authenticated;
drop trigger if exists club_guard_madhouse_acceptance_customer on public.club_customers;
create trigger club_guard_madhouse_acceptance_customer before insert or update of email,organisation_id,acceptance_test
on public.club_customers for each row execute function public.club_guard_madhouse_acceptance_customer();

create or replace function public.club_guard_madhouse_acceptance_membership()
returns trigger language plpgsql security definer set search_path=pg_catalog,public as $$
declare controlled boolean;
begin
  if new.organisation_id<>'fa44592a-1593-4ad3-a621-63a4a4bcbceb' then
    if new.acceptance_test then raise exception 'Acceptance test memberships are Madhouse-only' using errcode='42501'; end if;
    return new;
  end if;
  select enabled and expires_at>now() into controlled from public.club_madhouse_acceptance_control where organisation_id=new.organisation_id;
  if new.acceptance_test and not coalesce(controlled,false) then
    raise exception 'Synthetic acceptance memberships require the restricted test window' using errcode='42501';
  end if;
  if new.acceptance_test and (
    not exists(select 1 from public.club_membership_holders h join public.club_customers c
      on c.id=h.customer_id and c.organisation_id=h.organisation_id
      join public.club_madhouse_acceptance_recipients r
        on r.organisation_id=c.organisation_id and r.email=lower(btrim(c.email)) and r.active
      where h.organisation_id=new.organisation_id and h.membership_id=new.id and c.acceptance_test)
    or exists(select 1 from public.club_membership_holders h join public.club_customers c
      on c.id=h.customer_id and c.organisation_id=h.organisation_id
      where h.organisation_id=new.organisation_id and h.membership_id=new.id and not c.acceptance_test)
    or exists(select 1 from public.club_entitlement_grants g where g.organisation_id=new.organisation_id and g.membership_id=new.id)
    or exists(select 1 from public.club_membership_billing_arrangements a where a.organisation_id=new.organisation_id and a.membership_id=new.id)
    or exists(select 1 from public.club_membership_billing_obligations o where o.organisation_id=new.organisation_id and o.membership_id=new.id)
    or exists(select 1 from public.club_existing_member_payment_flows f where f.organisation_id=new.organisation_id and f.membership_id=new.id)
  ) then
    raise exception 'Synthetic memberships require an approved synthetic holder and no access or billing records' using errcode='42501';
  end if;
  if tg_op='UPDATE' and old.acceptance_test and not new.acceptance_test then
    raise exception 'Acceptance test classification cannot be removed' using errcode='42501';
  end if;
  return new;
end; $$;
revoke all on function public.club_guard_madhouse_acceptance_membership() from public,anon,authenticated;
drop trigger if exists club_guard_madhouse_acceptance_membership on public.club_memberships;
create trigger club_guard_madhouse_acceptance_membership before insert or update of organisation_id,acceptance_test
on public.club_memberships for each row execute function public.club_guard_madhouse_acceptance_membership();

create or replace function public.club_guard_madhouse_acceptance_entitlement()
returns trigger language plpgsql security definer set search_path=pg_catalog,public as $$
begin
  if new.organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb' and (
    (new.membership_id is not null and exists(select 1 from public.club_memberships m
      where m.id=new.membership_id and m.organisation_id=new.organisation_id and m.acceptance_test))
    or exists(select 1 from public.club_customers c where c.organisation_id=new.organisation_id
      and c.user_id=new.user_id and c.acceptance_test)
  ) then
    raise exception 'Synthetic acceptance members cannot receive entitlements' using errcode='42501';
  end if;
  return new;
end; $$;
revoke all on function public.club_guard_madhouse_acceptance_entitlement() from public,anon,authenticated;
drop trigger if exists club_guard_madhouse_acceptance_entitlement on public.club_entitlement_grants;
create trigger club_guard_madhouse_acceptance_entitlement
before insert or update of organisation_id,user_id,membership_id on public.club_entitlement_grants
for each row execute function public.club_guard_madhouse_acceptance_entitlement();

-- The normal holder trigger provisions PIN/QR credentials from product
-- entitlements. Preserve that implementation for all real customers, but make
-- its credential helper return an unavailable result for marked test members.
do $$ begin
  if to_regprocedure('public.club_ensure_person_access_credentials_acceptance_base(uuid,uuid)') is null then
    alter function public.club_ensure_person_access_credentials(uuid,uuid)
      rename to club_ensure_person_access_credentials_acceptance_base;
  end if;
end $$;
create or replace function public.club_ensure_person_access_credentials(p_organisation_id uuid,p_customer_id uuid)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
begin
  if exists(select 1 from public.club_customers c where c.id=p_customer_id
      and c.organisation_id=p_organisation_id and c.acceptance_test) then
    return jsonb_build_object('pin',null,'qrToken',null,'pinCredentialId',null,'qrCredentialId',null,
      'available',false,'reason','synthetic_acceptance_test');
  end if;
  return public.club_ensure_person_access_credentials_acceptance_base(p_organisation_id,p_customer_id);
end; $$;
revoke all on function public.club_ensure_person_access_credentials_acceptance_base(uuid,uuid) from public,anon,authenticated;
revoke all on function public.club_ensure_person_access_credentials(uuid,uuid) from public,anon,authenticated;

-- Also deny the derived projection, so reception and door decision paths do not
-- treat a synthetic, otherwise active Standard product as a usable entitlement.
create or replace function public.club_guard_madhouse_acceptance_access_projection()
returns trigger language plpgsql security definer set search_path=pg_catalog,public as $$
begin
  if new.organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb' and exists(
    select 1 from public.club_customers c where c.id=new.customer_id
      and c.organisation_id=new.organisation_id and c.acceptance_test
  ) then
    new.access_allowed:=false;
    new.access_state:='inactive';
    new.reason:='synthetic_acceptance_test';
    new.access_scope:=null;
    new.location_ids:='{}';
  end if;
  return new;
end; $$;
revoke all on function public.club_guard_madhouse_acceptance_access_projection() from public,anon,authenticated;
drop trigger if exists club_guard_madhouse_acceptance_access_projection on public.club_member_access_projection;
create trigger club_guard_madhouse_acceptance_access_projection
before insert or update on public.club_member_access_projection
for each row execute function public.club_guard_madhouse_acceptance_access_projection();

create or replace function public.club_guard_madhouse_acceptance_access_credential()
returns trigger language plpgsql security definer set search_path=pg_catalog,public as $$
begin
  if new.organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb' and exists(
    select 1 from public.club_customers c where c.id=new.customer_id
      and c.organisation_id=new.organisation_id and c.acceptance_test
  ) then
    raise exception 'Synthetic acceptance members cannot receive physical access credentials' using errcode='42501';
  end if;
  return new;
end; $$;
revoke all on function public.club_guard_madhouse_acceptance_access_credential() from public,anon,authenticated;
drop trigger if exists club_guard_madhouse_acceptance_access_credential on public.club_access_credentials;
create trigger club_guard_madhouse_acceptance_access_credential
before insert or update of organisation_id,customer_id on public.club_access_credentials
for each row execute function public.club_guard_madhouse_acceptance_access_credential();

create or replace function public.club_guard_madhouse_acceptance_billing_record()
returns trigger language plpgsql security definer set search_path=pg_catalog,public as $$
begin
  if new.organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'
    and exists(select 1 from public.club_memberships m where m.id=new.membership_id
      and m.organisation_id=new.organisation_id and m.acceptance_test) then
    raise exception 'Synthetic acceptance memberships cannot create collection arrangements or obligations' using errcode='42501';
  end if;
  return new;
end; $$;
revoke all on function public.club_guard_madhouse_acceptance_billing_record() from public,anon,authenticated;
drop trigger if exists club_guard_madhouse_acceptance_arrangement on public.club_membership_billing_arrangements;
create trigger club_guard_madhouse_acceptance_arrangement
before insert or update of organisation_id,membership_id on public.club_membership_billing_arrangements
for each row execute function public.club_guard_madhouse_acceptance_billing_record();
drop trigger if exists club_guard_madhouse_acceptance_obligation on public.club_membership_billing_obligations;
create trigger club_guard_madhouse_acceptance_obligation
before insert or update of organisation_id,membership_id on public.club_membership_billing_obligations
for each row execute function public.club_guard_madhouse_acceptance_billing_record();

create or replace function public.club_guard_madhouse_acceptance_billing_payment()
returns trigger language plpgsql security definer set search_path=pg_catalog,public as $$
begin
  if new.organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb' and exists(
    select 1 from public.club_membership_billing_obligations o join public.club_memberships m
      on m.id=o.membership_id and m.organisation_id=o.organisation_id
    where o.id=new.obligation_id and o.organisation_id=new.organisation_id and m.acceptance_test
  ) then raise exception 'Synthetic acceptance memberships cannot record billing payments' using errcode='42501'; end if;
  return new;
end; $$;
revoke all on function public.club_guard_madhouse_acceptance_billing_payment() from public,anon,authenticated;
drop trigger if exists club_guard_madhouse_acceptance_billing_payment on public.club_membership_billing_payments;
create trigger club_guard_madhouse_acceptance_billing_payment
before insert or update of organisation_id,obligation_id on public.club_membership_billing_payments
for each row execute function public.club_guard_madhouse_acceptance_billing_payment();

create or replace function public.club_guard_madhouse_acceptance_payment_flow()
returns trigger language plpgsql security definer set search_path=pg_catalog,public as $$
begin
  if new.organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb' and exists(
    select 1 from public.club_memberships m where m.id=new.membership_id
      and m.organisation_id=new.organisation_id and m.acceptance_test
  ) then raise exception 'Synthetic acceptance memberships cannot initiate Stripe billing' using errcode='42501'; end if;
  return new;
end; $$;
revoke all on function public.club_guard_madhouse_acceptance_payment_flow() from public,anon,authenticated;
drop trigger if exists club_guard_madhouse_acceptance_payment_flow on public.club_existing_member_payment_flows;
create trigger club_guard_madhouse_acceptance_payment_flow
before insert or update of organisation_id,membership_id on public.club_existing_member_payment_flows
for each row execute function public.club_guard_madhouse_acceptance_payment_flow();

create or replace function public.club_guard_madhouse_acceptance_invitation()
returns trigger language plpgsql security definer set search_path=pg_catalog,public as $$
declare controlled boolean; campaign boolean; is_synthetic boolean;
begin
  if new.organisation_id<>'fa44592a-1593-4ad3-a621-63a4a4bcbceb' then return new; end if;
  select c.acceptance_test into is_synthetic from public.club_customers c
    where c.id=new.customer_id and c.organisation_id=new.organisation_id;
  select enabled and expires_at>now(),campaign_enabled into controlled,campaign from public.club_madhouse_acceptance_control
    where organisation_id=new.organisation_id;
  if coalesce(is_synthetic,false) then
    if not coalesce(controlled,false) or coalesce(campaign,false) or not exists(
      select 1 from public.club_customers c where c.id=new.customer_id and c.organisation_id=new.organisation_id
        and lower(btrim(coalesce(c.email,'')))=lower(btrim(new.invited_email))) or not exists(
      select 1 from public.club_madhouse_acceptance_recipients r where r.organisation_id=new.organisation_id
        and r.active and r.email=lower(btrim(new.invited_email))) then
      raise exception 'Synthetic invitations require the open bounded acceptance window and an approved recipient' using errcode='42501';
    end if;
  elsif not coalesce(campaign,false) then
    raise exception 'Madhouse invitations are disabled outside the approved acceptance or campaign window' using errcode='42501';
  end if;
  return new;
end; $$;
revoke all on function public.club_guard_madhouse_acceptance_invitation() from public,anon,authenticated;
drop trigger if exists club_guard_madhouse_acceptance_invitation on public.club_madhouse_member_activation_invitations;
create trigger club_guard_madhouse_acceptance_invitation before insert or update of invited_email,customer_id,organisation_id
on public.club_madhouse_member_activation_invitations for each row execute function public.club_guard_madhouse_acceptance_invitation();

-- In acceptance-only mode the worker receives a recipient assertion from this
-- service-role function only after checking the immutable database allowlist.
create or replace function public.club_get_madhouse_member_activation_delivery_context(p_invitation_id uuid)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare i public.club_madhouse_member_activation_invitations%rowtype; c public.club_customers%rowtype;
  o public.club_organisations%rowtype; v_state text; v_acceptance_only boolean:=false; v_campaign boolean:=false;
begin
  if auth.role()<>'service_role' then raise exception 'Service access required' using errcode='42501'; end if;
  select enabled and expires_at>now(),campaign_enabled into v_acceptance_only,v_campaign from public.club_madhouse_acceptance_control
    where organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb';
  select * into i from public.club_madhouse_member_activation_invitations where id=p_invitation_id
    and organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb' for update;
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
  if c.acceptance_test and not exists(
    select 1 from public.club_madhouse_acceptance_recipients r where r.organisation_id=i.organisation_id
      and r.active and r.email=i.invited_email) then
    update public.club_madhouse_member_activation_invitations set status='exception',failure_code='acceptance_recipient_blocked',updated_at=now() where id=i.id;
    return null;
  end if;
  if c.acceptance_test is not true and not coalesce(v_campaign,false) and not coalesce(v_acceptance_only,false) then
    update public.club_madhouse_member_activation_invitations set status='exception',failure_code='acceptance_recipient_blocked',updated_at=now() where id=i.id;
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
end; $$;
revoke all on function public.club_get_madhouse_member_activation_delivery_context(uuid) from public,anon,authenticated;
grant execute on function public.club_get_madhouse_member_activation_delivery_context(uuid) to service_role;

-- Keep synthetic members out of the staff invitation preview unless the
-- bounded acceptance window is open. The queue trigger independently enforces it.
do $$ begin
  if to_regprocedure('public.club_preview_madhouse_member_activation_invitations_acceptance_base(uuid)') is null then
    alter function public.club_preview_madhouse_member_activation_invitations(uuid)
      rename to club_preview_madhouse_member_activation_invitations_acceptance_base;
  end if;
end $$;
create or replace function public.club_preview_madhouse_member_activation_invitations(p_organisation_id uuid)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public as $$
declare source jsonb; members jsonb; counts jsonb; eligible integer;
begin
  source:=public.club_preview_madhouse_member_activation_invitations_acceptance_base(p_organisation_id);
  with filtered as (
    select x.item
    from jsonb_array_elements(coalesce(source->'members','[]'::jsonb)) as x(item)
    where not exists(
      select 1 from public.club_customers c
      where c.organisation_id=p_organisation_id and c.id=(x.item->>'customer_id')::uuid and c.acceptance_test
        and not exists(
          select 1 from public.club_madhouse_acceptance_control control
          where control.organisation_id=p_organisation_id and control.enabled and control.expires_at>now()
            and not control.campaign_enabled
            and exists(select 1 from public.club_madhouse_acceptance_recipients r
              where r.organisation_id=p_organisation_id and r.active and r.email=lower(btrim(c.email)))
        )
    )
    and (
      not exists(select 1 from public.club_madhouse_acceptance_control control
        where control.organisation_id=p_organisation_id and control.enabled and control.expires_at>now()
          and not control.campaign_enabled)
      or exists(select 1 from public.club_customers c
        join public.club_madhouse_acceptance_recipients r
          on r.organisation_id=c.organisation_id and r.active and r.email=lower(btrim(c.email))
        where c.organisation_id=p_organisation_id and c.id=(x.item->>'customer_id')::uuid and c.acceptance_test)
    )
  )
  select coalesce(jsonb_agg(f.item order by lower(coalesce(f.item->>'display_name',''))),'[]'::jsonb),
    coalesce((select jsonb_object_agg(s.state,s.n) from (
      select item->>'state' state,count(*)::integer n from filtered group by item->>'state'
    ) s),'{}'::jsonb),
    count(*) filter(where coalesce((f.item->>'sendable')::boolean,false))::integer
  into members,counts,eligible
  from filtered f;
  return jsonb_build_object('members',coalesce(members,'[]'::jsonb),'counts',coalesce(counts,'{}'::jsonb),'eligible_count',coalesce(eligible,0));
end; $$;
revoke all on function public.club_preview_madhouse_member_activation_invitations_acceptance_base(uuid) from public,anon;
revoke all on function public.club_preview_madhouse_member_activation_invitations(uuid) from public,anon;
grant execute on function public.club_preview_madhouse_member_activation_invitations(uuid) to authenticated;

-- Preserve the canonical directory output while suppressing marked acceptance records.
do $$ begin
  if to_regprocedure('public.club_list_member_summaries_acceptance_base(uuid)') is null then
    alter function public.club_list_member_summaries(uuid) rename to club_list_member_summaries_acceptance_base;
  end if;
  if to_regprocedure('public.club_list_unlinked_membership_customers_acceptance_base(uuid)') is null then
    alter function public.club_list_unlinked_membership_customers(uuid) rename to club_list_unlinked_membership_customers_acceptance_base;
  end if;
end $$;
create or replace function public.club_list_member_summaries(p_organisation_id uuid)
returns jsonb language sql security definer set search_path=pg_catalog,public as $$
  select coalesce(jsonb_agg(x.item),'[]'::jsonb) from jsonb_array_elements(coalesce(public.club_list_member_summaries_acceptance_base(p_organisation_id),'[]'::jsonb)) x(item)
  where not exists(select 1 from public.club_customers c where c.organisation_id=p_organisation_id
    and c.acceptance_test and c.user_id=nullif(x.item->>'user_id','')::uuid)
$$;
create or replace function public.club_list_unlinked_membership_customers(p_organisation_id uuid)
returns jsonb language sql security definer set search_path=pg_catalog,public as $$
  select coalesce(jsonb_agg(x.item),'[]'::jsonb) from jsonb_array_elements(coalesce(public.club_list_unlinked_membership_customers_acceptance_base(p_organisation_id),'[]'::jsonb)) x(item)
  where not exists(select 1 from public.club_customers c where c.organisation_id=p_organisation_id
    and c.id=(x.item->>'id')::uuid and c.acceptance_test)
$$;
revoke all on function public.club_list_member_summaries_acceptance_base(uuid),public.club_list_unlinked_membership_customers_acceptance_base(uuid) from public,anon,authenticated;
revoke all on function public.club_list_member_summaries(uuid),public.club_list_unlinked_membership_customers(uuid) from public,anon;
grant execute on function public.club_list_member_summaries(uuid),public.club_list_unlinked_membership_customers(uuid) to authenticated;

-- Self-claim remains the same for ordinary members. A synthetic acceptance
-- identity is linked normally, but receives no inherited grants/entitlements.
create or replace function public.club_claim_existing_member(p_organisation_id uuid,p_customer_id uuid)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_email text; v_verified timestamptz; v_count integer; c public.club_customers%rowtype;
  h record; e record; actor_role text; v_local text; v_domain text;
begin
  select lower(btrim(email)),email_confirmed_at into v_email,v_verified from auth.users where id=auth.uid();
  if auth.uid() is null or v_verified is null or v_email is null then raise exception 'Verified account required' using errcode='42501'; end if;
  v_local:=split_part(v_email,'@',1); v_domain:=split_part(v_email,'@',2);
  if v_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
     or v_domain in ('example.com','example.net','example.org','invalid','localhost')
     or v_local in ('admin','family','info','membership','noreply','no-reply','shared','test','unknown','placeholder')
     or v_local like '%placeholder%' then raise exception 'This email needs staff identity verification' using errcode='42501'; end if;
  select count(*) into v_count from public.club_customers where organisation_id=p_organisation_id and lower(btrim(email))=v_email;
  if v_count<>1 then raise exception 'Member record is missing or ambiguous' using errcode='42501'; end if;
  select * into c from public.club_customers where id=p_customer_id and organisation_id=p_organisation_id
    and user_id is null and lower(btrim(email))=v_email for update;
  if not found then raise exception 'Member record does not match this account' using errcode='42501'; end if;
  if exists(select 1 from public.club_member_import_identities where organisation_id=p_organisation_id
    and customer_id=c.id and source_system='clubmanager'
    and public.club_imported_member_email_is_ambiguous(p_organisation_id,c.id,v_email)) then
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
      select auth.uid(),h.organisation_id,h.id,e.entitlement_key,e.scope,coalesce(e.location_ids,'{}'),
        e.allowance_quantity,e.allowance_period,e.discount_percent,e.discount_period,e.discount_max_uses,
        h.starts_at,h.ends_at,h.source from public.club_product_entitlements e where e.product_id=h.product_id
        and e.organisation_id=p_organisation_id
        and not exists(select 1 from public.club_entitlement_grants g where g.membership_id=h.id
          and g.user_id=auth.uid() and g.entitlement_key=e.entitlement_key);
    end if;
  end loop;
  select role into actor_role from public.club_members where organisation_id=p_organisation_id and user_id=auth.uid();
  insert into public.club_audit_events(organisation_id,actor_user_id,actor_role,action,target_type,target_id,metadata)
    values(p_organisation_id,auth.uid(),actor_role,'member.account_self_claimed','customer',c.id,
      jsonb_build_object('match','verified_email','acceptance_test',c.acceptance_test));
  return jsonb_build_object('customer_id',c.id,'status','linked','acceptance_test',c.acceptance_test);
end; $$;
revoke all on function public.club_claim_existing_member(uuid,uuid) from public,anon;
grant execute on function public.club_claim_existing_member(uuid,uuid) to authenticated;

-- The finance member-count dashboard excludes synthetic test memberships and
-- synthetic customer identities, even if those records hold active products.
create or replace function public.club_finance_member_counts_secure(p_organisation_id uuid)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public as $$
declare result jsonb;
begin
  if auth.uid() is null or not public.club_capability_allowed(p_organisation_id,auth.uid(),'finance.view') then
    raise exception 'Finance access is not permitted' using errcode='42501';
  end if;
  with active_holders as (
    select coalesce(h.user_id::text,c.user_id::text,h.customer_id::text) person_key,
      coalesce(member.preferred_location_id,c.preferred_location_id) home_location_id
    from public.club_memberships membership
    join public.club_products product on product.id=membership.product_id and product.organisation_id=membership.organisation_id
    join public.club_membership_holders h on h.membership_id=membership.id and h.organisation_id=membership.organisation_id
    left join public.club_customers c on c.id=h.customer_id and c.organisation_id=h.organisation_id
    left join public.club_members member on member.organisation_id=h.organisation_id and member.user_id=coalesce(h.user_id,c.user_id)
    where membership.organisation_id=p_organisation_id and membership.status='active' and membership.starts_at<=now()
      and (membership.ends_at is null or membership.ends_at>now()) and product.kind='membership'
      and not membership.acceptance_test and not coalesce(c.acceptance_test,false)
      and coalesce(h.user_id::text,c.user_id::text,h.customer_id::text) is not null
  ), people_raw as (
    select person_key,count(distinct home_location_id)::integer location_count,(array_agg(distinct home_location_id))[1] candidate_location_id
    from active_holders group by person_key
  ), people as (
    select raw.person_key,
      case when raw.location_count=1 and exists(select 1 from public.club_locations l where l.id=raw.candidate_location_id and l.organisation_id=p_organisation_id and l.active) then raw.candidate_location_id else null end home_location_id,
      case when raw.location_count>1 then 'conflicting' when raw.location_count=0 or not exists(select 1 from public.club_locations l where l.id=raw.candidate_location_id and l.organisation_id=p_organisation_id and l.active) then 'unassigned' else 'assigned' end home_location_state
    from people_raw raw
  ), counts as (
    select location.id,location.name,count(distinct holder.person_key)::integer member_count from public.club_locations location
    left join people holder on holder.home_location_id=location.id
    where location.organisation_id=p_organisation_id and location.active group by location.id,location.name
  )
  select jsonb_build_object('as_of',now(),'active_members',(select count(*)::integer from people),
    'unassigned_members',(select count(*)::integer from people where home_location_state='unassigned'),
    'conflicting_home_locations',(select count(*)::integer from people where home_location_state='conflicting'),
    'locations',coalesce((select jsonb_agg(jsonb_build_object('id',id,'name',name,'active_members',member_count) order by name) from counts),'[]'::jsonb)) into result;
  return result;
end; $$;
revoke all on function public.club_finance_member_counts_secure(uuid) from public,anon,authenticated;
grant execute on function public.club_finance_member_counts_secure(uuid) to authenticated;

do $$ begin
  if (select enabled or expires_at is not null or campaign_enabled
      from public.club_madhouse_acceptance_control
      where organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb') then
    raise exception 'Acceptance window must remain closed after migration installation';
  end if;
  if (select count(*) from public.club_madhouse_acceptance_recipients
      where organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb' and active
        and email in ('testing@r12.live','testing2@r12.live')) <> 2 then
    raise exception 'The exact two-recipient acceptance allowlist is incomplete';
  end if;
  if not exists(select 1 from pg_trigger where tgname='club_guard_madhouse_acceptance_access_credential' and not tgisinternal)
     or not exists(select 1 from pg_trigger where tgname='club_guard_madhouse_acceptance_access_projection' and not tgisinternal)
     or not exists(select 1 from pg_trigger where tgname='club_guard_madhouse_acceptance_entitlement' and not tgisinternal)
     or not exists(select 1 from pg_trigger where tgname='club_guard_madhouse_acceptance_payment_flow' and not tgisinternal)
     or not exists(select 1 from pg_trigger where tgname='club_guard_madhouse_acceptance_invitation' and not tgisinternal)
     or position('acceptance_test' in pg_get_functiondef('public.club_finance_member_counts_secure(uuid)'::regprocedure))=0 then
    raise exception 'Acceptance access, collection, or finance protections were not installed';
  end if;
end $$;

commit;
