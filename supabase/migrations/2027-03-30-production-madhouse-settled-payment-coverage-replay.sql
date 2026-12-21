-- Reconcile paid recurring membership periods without initiating or changing
-- provider collections.  The preceding coverage migration installed the
-- payment triggers, but its membership audit INSERT omitted the required
-- club_audit_events.actor_user_id, causing a settled webhook transaction to
-- roll back when the trigger tried to extend validity.
begin;
set local lock_timeout='5s';
set local statement_timeout='60s';

do $preflight$
begin
  if to_regclass('public.club_memberships') is null
     or to_regclass('public.club_membership_billing_arrangements') is null
     or to_regclass('public.club_membership_billing_obligations') is null
     or to_regclass('public.club_membership_billing_payments') is null
     or to_regclass('public.club_membership_billing_provider_events') is null
     or to_regclass('public.club_membership_payment_access_suspensions') is null
     or to_regclass('public.club_membership_shared_contracts') is null
     or to_regclass('public.club_entitlement_grants') is null
     or to_regprocedure('public.club_next_membership_billing_due(timestamptz,text)') is null then
    raise exception 'Paid membership coverage prerequisites are missing';
  end if;
  if to_regprocedure('public.club_apply_paid_membership_obligation_coverage(uuid)') is null
     or not exists(select 1 from pg_trigger where tgrelid='public.club_membership_billing_obligations'::regclass
       and tgname='club_apply_paid_membership_obligation_coverage' and not tgisinternal and tgenabled<>'D')
     or not exists(select 1 from pg_trigger where tgrelid='public.club_membership_billing_payments'::regclass
       and tgname='club_apply_paid_membership_payment_coverage' and not tgisinternal and tgenabled<>'D') then
    raise exception 'The reviewed membership coverage migration must be installed first';
  end if;
  if not exists(select 1 from information_schema.columns where table_schema='public'
    and table_name='club_membership_billing_payments' and column_name='provider_event_key')
    or not exists(select 1 from information_schema.columns where table_schema='public'
    and table_name='club_memberships' and column_name='end_requested_at') then
    raise exception 'Paid membership coverage schema does not match the reviewed release';
  end if;
end;
$preflight$;

-- System settlement evidence belongs in a provider-keyed append-only ledger.
-- A human Club audit actor is intentionally not fabricated for a webhook.
create table if not exists public.club_membership_coverage_reconciliation_events (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.club_organisations(id) on delete cascade,
  membership_id uuid not null,
  obligation_id uuid not null,
  provider_type text not null check(provider_type in ('stripe','gocardless')),
  provider_event_key text not null,
  coverage_start_at timestamptz not null,
  coverage_end_at timestamptz not null,
  settled_amount_minor bigint not null check(settled_amount_minor>0),
  currency text not null check(currency='GBP'),
  membership_ends_at_before timestamptz,
  membership_ends_at_after timestamptz not null,
  entitlement_rows_refreshed integer not null default 0 check(entitlement_rows_refreshed>=0),
  reconciled_at timestamptz not null default now(),
  unique(organisation_id,provider_event_key),
  foreign key(membership_id,organisation_id) references public.club_memberships(id,organisation_id) on delete restrict,
  foreign key(obligation_id,organisation_id) references public.club_membership_billing_obligations(id,organisation_id) on delete restrict
);
alter table public.club_membership_coverage_reconciliation_events enable row level security;
revoke all on public.club_membership_coverage_reconciliation_events from public,anon,authenticated,service_role;

create or replace function public.club_reject_membership_coverage_event_mutation()
returns trigger language plpgsql security definer set search_path=pg_catalog,public as $$
begin
  raise exception 'Membership coverage reconciliation evidence is append-only' using errcode='55000';
end;
$$;
revoke all on function public.club_reject_membership_coverage_event_mutation() from public,anon,authenticated,service_role;
drop trigger if exists club_membership_coverage_event_append_only on public.club_membership_coverage_reconciliation_events;
create trigger club_membership_coverage_event_append_only
before update or delete on public.club_membership_coverage_reconciliation_events
for each row execute function public.club_reject_membership_coverage_event_mutation();

create or replace function public.club_apply_paid_membership_obligation_coverage(p_obligation_id uuid)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare
  o public.club_membership_billing_obligations%rowtype;
  a public.club_membership_billing_arrangements%rowtype;
  m public.club_memberships%rowtype;
  product_row public.club_products%rowtype;
  period_end timestamptz;
  payment_total bigint;
  source_event_key text;
  desired_end timestamptz;
  paid_through date;
  grants_refreshed integer:=0;
  membership_changed boolean:=false;
begin
  select * into o from public.club_membership_billing_obligations where id=p_obligation_id for update;
  if not found or o.provider_type is null or o.provider_type not in ('stripe','gocardless') or o.state not in ('paid','recovered') then
    return jsonb_build_object('extended',false,'reason','not_a_successful_membership_payment');
  end if;
  select coalesce(sum(pay.amount_minor),0),
         (array_agg(pay.provider_event_key order by pay.occurred_at desc,pay.created_at desc))[1]
    into payment_total,source_event_key
    from public.club_membership_billing_payments pay
   where pay.obligation_id=o.id and pay.organisation_id=o.organisation_id and pay.currency=o.currency;
  if payment_total<o.amount_minor or source_event_key is null then
    return jsonb_build_object('extended',false,'reason','payment_not_fully_settled');
  end if;
  select * into a from public.club_membership_billing_arrangements
   where id=o.arrangement_id and organisation_id=o.organisation_id for update;
  if not found or a.membership_id<>o.membership_id or a.provider_type<>o.provider_type then
    return jsonb_build_object('extended',false,'reason','arrangement_mismatch');
  end if;
  select * into m from public.club_memberships where id=o.membership_id and organisation_id=o.organisation_id for update;
  if not found or m.status='cancelled' or m.ended_at is not null or m.end_requested_at is not null then
    return jsonb_build_object('extended',false,'reason','membership_ended_or_cancellation_requested');
  end if;
  select * into product_row from public.club_products where id=m.product_id and organisation_id=m.organisation_id;
  if not found or product_row.kind<>'membership' or product_row.is_lifetime or product_row.billing<>'recurring' then
    return jsonb_build_object('extended',false,'reason','not_a_recurring_non_lifetime_membership');
  end if;
  period_end:=coalesce(o.coverage_end_at,public.club_next_membership_billing_due(o.next_due_at,o.frequency));
  if period_end is null or period_end<=coalesce(o.coverage_start_at,o.next_due_at) then
    return jsonb_build_object('extended',false,'reason','billing_period_unverifiable');
  end if;

  if o.provider_status in ('paid','paid_out') then
    update public.club_membership_payment_access_suspensions
       set active=false,cleared_at=now()
     where obligation_id=o.id and organisation_id=o.organisation_id and active;
  end if;

  desired_end:=greatest(coalesce(m.ends_at,m.starts_at),period_end);
  update public.club_memberships
     set ends_at=desired_end,
         status=case when status='expired' and period_end>now() then 'active' else status end,
         updated_at=now()
   where id=m.id and organisation_id=m.organisation_id
     and status in ('active','expired') and ended_at is null and end_requested_at is null
     and (ends_at is distinct from desired_end or (status='expired' and period_end>now()));
  membership_changed:=found;

  -- Repair all existing grants on this exact membership, including every
  -- covered household member. Never infer or create a holder/grant here.
  update public.club_entitlement_grants
     set ends_at=desired_end
   where membership_id=m.id and organisation_id=m.organisation_id
     and ends_at is distinct from desired_end;
  get diagnostics grants_refreshed=row_count;

  -- paid_through is derived from the proven billing-period end, not a later
  -- unrelated membership end. External collection authority remains intact.
  paid_through:=((period_end-interval '1 microsecond') at time zone 'Europe/London')::date;
  update public.club_membership_shared_contracts
     set paid_through_date=greatest(coalesce(paid_through_date,paid_through),paid_through),updated_at=now()
   where membership_id=m.id and organisation_id=m.organisation_id;

  if membership_changed or grants_refreshed>0 then
    insert into public.club_membership_coverage_reconciliation_events(
      organisation_id,membership_id,obligation_id,provider_type,provider_event_key,
      coverage_start_at,coverage_end_at,settled_amount_minor,currency,
      membership_ends_at_before,membership_ends_at_after,entitlement_rows_refreshed
    ) values (
      m.organisation_id,m.id,o.id,o.provider_type,source_event_key,
      coalesce(o.coverage_start_at,o.next_due_at),period_end,payment_total,o.currency,
      m.ends_at,desired_end,grants_refreshed
    ) on conflict(organisation_id,provider_event_key) do nothing;
  end if;
  return jsonb_build_object('extended',membership_changed,'membership_id',m.id,
    'ends_at',desired_end,'entitlements_refreshed',grants_refreshed,
    'period_end_exclusive',period_end,'provider_event_key',source_event_key);
end;
$$;
alter function public.club_apply_paid_membership_obligation_coverage(uuid) owner to postgres;
revoke all on function public.club_apply_paid_membership_obligation_coverage(uuid) from public,anon,authenticated,service_role;

-- Replay already-settled obligations through the exact same guarded helper.
-- This is idempotent and includes externally controlled arrangements only
-- when a payment is already linked to an exact R12 obligation and membership.
do $replay$
declare item record; result jsonb; replayed integer:=0; ineligible integer:=0;
begin
  for item in
    select o.id
      from public.club_membership_billing_obligations o
      join public.club_membership_billing_arrangements a
        on a.id=o.arrangement_id and a.organisation_id=o.organisation_id
      join public.club_memberships m
        on m.id=o.membership_id and m.organisation_id=o.organisation_id
     where o.organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid
       and o.provider_type in ('stripe','gocardless')
       and o.state in ('paid','recovered')
       and a.membership_id=o.membership_id
       and a.provider_type=o.provider_type
       and m.status in ('active','expired')
       and m.ended_at is null and m.end_requested_at is null
       and exists(select 1 from public.club_membership_billing_payments pay
         where pay.obligation_id=o.id and pay.organisation_id=o.organisation_id and pay.currency=o.currency)
     order by o.created_at,o.id
  loop
    result:=public.club_apply_paid_membership_obligation_coverage(item.id);
    if coalesce((result->>'extended')::boolean,false)
       or coalesce((result->>'entitlements_refreshed')::integer,0)>0 then
      replayed:=replayed+1;
    else
      ineligible:=ineligible+1;
    end if;
  end loop;
  perform set_config('r12.membership_coverage.replayed',replayed::text,true);
  perform set_config('r12.membership_coverage.ineligible',ineligible::text,true);
end;
$replay$;

do $postflight$
begin
  if to_regprocedure('public.club_apply_paid_membership_obligation_coverage(uuid)') is null
     or not exists(select 1 from pg_trigger where tgrelid='public.club_membership_billing_obligations'::regclass
       and tgname='club_apply_paid_membership_obligation_coverage' and not tgisinternal and tgenabled<>'D')
     or not exists(select 1 from pg_trigger where tgrelid='public.club_membership_billing_payments'::regclass
       and tgname='club_apply_paid_membership_payment_coverage' and not tgisinternal and tgenabled<>'D') then
    raise exception 'Paid membership settlement triggers are missing';
  end if;
  if has_function_privilege('authenticated','public.club_apply_paid_membership_obligation_coverage(uuid)','execute')
     or has_table_privilege('authenticated','public.club_membership_coverage_reconciliation_events','select') then
    raise exception 'Membership coverage reconciliation boundary is too broad';
  end if;
  if exists(select 1 from public.club_membership_coverage_reconciliation_events e
      join public.club_membership_billing_obligations o on o.id=e.obligation_id and o.organisation_id=e.organisation_id
      where e.organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid
        and (e.membership_id<>o.membership_id or e.provider_type<>o.provider_type
          or e.coverage_end_at<=e.coverage_start_at)) then
    raise exception 'Coverage reconciliation evidence failed integrity verification';
  end if;
end;
$postflight$;
commit;
