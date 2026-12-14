-- Controlled, operator-only Madhouse acceptance. Unrestricted invitations remain gated off.
begin;

do $$ begin
  if to_regclass('public.r12_schema_migrations') is null
     or to_regclass('public.club_customers') is null
     or to_regclass('public.club_memberships') is null
     or to_regclass('public.club_madhouse_member_activation_invitations') is null
     or to_regclass('public.club_member_notification_intents') is null
     or to_regprocedure('public.club_list_member_summaries(uuid)') is null
     or to_regprocedure('public.club_list_unlinked_membership_customers(uuid)') is null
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
  if tg_op='UPDATE' and old.acceptance_test and not new.acceptance_test then
    raise exception 'Acceptance test classification cannot be removed' using errcode='42501';
  end if;
  return new;
end; $$;
revoke all on function public.club_guard_madhouse_acceptance_membership() from public,anon,authenticated;
drop trigger if exists club_guard_madhouse_acceptance_membership on public.club_memberships;
create trigger club_guard_madhouse_acceptance_membership before insert or update of organisation_id,acceptance_test
on public.club_memberships for each row execute function public.club_guard_madhouse_acceptance_membership();

create or replace function public.club_guard_madhouse_acceptance_invitation()
returns trigger language plpgsql security definer set search_path=pg_catalog,public as $$
declare controlled boolean; campaign boolean; is_synthetic boolean;
begin
  if new.organisation_id<>'fa44592a-1593-4ad3-a621-63a4a4bcbceb' then return new; end if;
  select enabled and expires_at>now(),campaign_enabled into controlled,campaign from public.club_madhouse_acceptance_control
    where organisation_id=new.organisation_id;
  if coalesce(campaign,false) then return new; end if;
  if not coalesce(controlled,false) then
    raise exception 'Madhouse invitations are disabled outside the approved test window' using errcode='42501';
  end if;
  select c.acceptance_test into is_synthetic from public.club_customers c
    where c.id=new.customer_id and c.organisation_id=new.organisation_id
      and lower(btrim(coalesce(c.email,'')))=lower(btrim(new.invited_email))
      and exists(select 1 from public.club_madhouse_acceptance_recipients r where r.organisation_id=new.organisation_id
        and r.active and r.email=lower(btrim(new.invited_email)));
  if not coalesce(is_synthetic,false) then
    raise exception 'Acceptance mode permits invitations only to marked synthetic test members at approved addresses' using errcode='42501';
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
  if not coalesce(v_campaign,false) and (not coalesce(v_acceptance_only,false) or not c.acceptance_test or not exists(
    select 1 from public.club_madhouse_acceptance_recipients r where r.organisation_id=i.organisation_id
      and r.active and r.email=i.invited_email)) then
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

commit;
