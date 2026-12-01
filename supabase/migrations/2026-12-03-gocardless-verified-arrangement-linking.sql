-- Bind an already existing R12 billing arrangement to a verified live
-- GoCardless account. This does not create obligations, payments, mandates,
-- subscriptions, membership changes or collection permissions.

do $preflight$
begin
  if to_regclass('public.club_membership_billing_arrangements') is null
    or to_regclass('public.club_membership_holders') is null
    or to_regclass('public.club_customers') is null
    or to_regclass('public.club_audit_events') is null then
    raise exception 'GoCardless arrangement-link prerequisites are missing';
  end if;
  if not exists (
    select 1 from information_schema.columns
    where table_schema='public' and table_name='club_membership_billing_arrangements'
      and column_name='provider_account_key'
  ) then
    raise exception 'Apply the 2026-12-01 GoCardless account-routing migration first';
  end if;
end;
$preflight$;

create or replace function public.club_link_verified_gocardless_arrangement(
  p_actor_user_id uuid,
  p_organisation_id uuid,
  p_arrangement_id uuid,
  p_account_key text,
  p_provider_customer_reference text,
  p_provider_mandate_reference text,
  p_provider_status text,
  p_reason text
) returns jsonb
language plpgsql security definer set search_path=pg_catalog,public as $$
declare
  a public.club_membership_billing_arrangements%rowtype;
  actor_role text;
begin
  if auth.role()<>'service_role' or p_actor_user_id is null then
    raise exception 'GoCardless arrangement link must use the authenticated application service' using errcode='42501';
  end if;
  select role into actor_role from public.club_members
    where organisation_id=p_organisation_id and user_id=p_actor_user_id and active
      and role in ('owner','gym_admin');
  if auth.uid() is null or actor_role is null then
    raise exception 'GoCardless account linking requires active owner or gym admin access' using errcode='42501';
  end if;
  if not exists(select 1 from public.club_organisations where id=p_organisation_id and lower(slug)='madhouse-gym' and active) then
    raise exception 'Madhouse organisation is unavailable' using errcode='42501';
  end if;
  if p_account_key not in ('carlton','rotherham')
    or p_provider_status is distinct from 'active'
    or nullif(btrim(p_provider_customer_reference),'') is null
    or p_provider_mandate_reference !~ '^MD[A-Za-z0-9_-]+$'
    or length(btrim(coalesce(p_reason,''))) not between 10 and 500 then
    raise exception 'Verified GoCardless arrangement evidence is invalid' using errcode='22023';
  end if;

  select * into a from public.club_membership_billing_arrangements
    where id=p_arrangement_id and organisation_id=p_organisation_id for update;
  if not found or a.provider_type<>'gocardless' or a.payment_method_family<>'direct_debit'
    or a.provider_customer_reference is distinct from p_provider_customer_reference
    or a.provider_subscription_reference is distinct from p_provider_mandate_reference then
    raise exception 'Existing R12 arrangement does not match the verified provider references' using errcode='23514';
  end if;
  if not exists(select 1 from public.club_membership_holders h
      where h.membership_id=a.membership_id and h.user_id=a.user_id)
    or not exists(select 1 from public.club_customers c
      where c.id=a.customer_id and c.organisation_id=a.organisation_id and c.user_id=a.user_id) then
    raise exception 'R12 billing customer and membership holder do not identify the same account' using errcode='23514';
  end if;
  if a.provider_account_key is not null and a.provider_account_key<>p_account_key then
    raise exception 'Arrangement is already assigned to a different GoCardless account' using errcode='23514';
  end if;
  if exists(select 1 from public.club_membership_billing_arrangements other
      where other.organisation_id=p_organisation_id and other.provider_type='gocardless'
        and other.id<>a.id and other.provider_account_key is distinct from p_account_key
        and (other.provider_customer_reference=p_provider_customer_reference
          or other.provider_subscription_reference=p_provider_mandate_reference)) then
    raise exception 'Provider reference conflicts with another R12 arrangement' using errcode='23505';
  end if;

  if a.provider_account_key=p_account_key then
    return jsonb_build_object('linked',true,'already_linked',true,'arrangement_id',a.id);
  end if;
  update public.club_membership_billing_arrangements
    set provider_account_key=p_account_key,updated_at=now()
    where id=a.id and organisation_id=p_organisation_id;
  insert into public.club_audit_events(
    organisation_id,actor_user_id,actor_role,action,target_type,target_id,reason,metadata
  ) values (
    p_organisation_id,p_actor_user_id,actor_role,'gocardless.existing_arrangement_linked',
    'membership_billing_arrangement',a.id,btrim(p_reason),
    jsonb_build_object('account_key',p_account_key,'provider_status',p_provider_status,
      'customer_reference',p_provider_customer_reference,'mandate_reference',p_provider_mandate_reference,
      'collection_worker_enabled',false)
  );
  return jsonb_build_object('linked',true,'already_linked',false,'arrangement_id',a.id);
end;
$$;

revoke all on function public.club_link_verified_gocardless_arrangement(uuid,uuid,uuid,text,text,text,text,text) from public,anon,authenticated;
grant execute on function public.club_link_verified_gocardless_arrangement(uuid,uuid,uuid,text,text,text,text,text) to service_role;
