-- Staff can record money already received and allocate it to one or more
-- existing memberships, including a verified household payer allocation. This
-- does not create provider collections.
begin;

do $$
begin
  if to_regclass('public.club_memberships') is null
    or to_regclass('public.club_membership_holders') is null
    or to_regclass('public.club_membership_counter_payments') is null
    or to_regclass('public.club_membership_billing_arrangements') is null
    or to_regclass('public.club_membership_billing_obligations') is null
    or to_regclass('public.club_membership_billing_payments') is null
    or to_regclass('public.club_membership_shared_contracts') is null
    or to_regclass('public.club_provider_financial_transactions') is null
    or to_regclass('public.club_locations') is null
    or to_regclass('public.club_customers') is null
    or to_regclass('public.club_members') is null
    or to_regclass('public.club_entitlement_grants') is null
    or to_regclass('public.club_product_entitlements') is null
    or to_regclass('public.club_audit_events') is null
    or to_regprocedure('public.club_capability_allowed(uuid,uuid,text)') is null then
    raise exception 'Manual membership payment prerequisites are missing';
  end if;
end $$;

create table if not exists public.club_manual_membership_payment_receipts (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null,
  location_id uuid not null,
  method text not null check (method in ('cash','bank_transfer','external_card')),
  amount_minor integer not null check (amount_minor > 0),
  currency text not null default 'GBP' check (currency='GBP'),
  payment_received_at timestamptz not null,
  external_reference text,
  evidence_note text not null,
  idempotency_key text not null,
  recorded_by uuid not null,
  created_at timestamptz not null default now(),
  unique (organisation_id,idempotency_key)
);

create unique index if not exists club_manual_membership_receipt_reference_unique
  on public.club_manual_membership_payment_receipts(organisation_id,lower(btrim(external_reference)))
  where external_reference is not null and btrim(external_reference)<>'';

create table if not exists public.club_manual_membership_payment_allocations (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null,
  receipt_id uuid not null references public.club_manual_membership_payment_receipts(id) on delete restrict,
  membership_id uuid not null references public.club_memberships(id) on delete restrict,
  customer_id uuid not null,
  amount_minor integer not null check (amount_minor > 0),
  billing_period_start date not null,
  billing_period_end date not null,
  paid_through_date date not null,
  idempotency_key text not null,
  recorded_by uuid not null,
  created_at timestamptz not null default now(),
  check (billing_period_end>=billing_period_start and paid_through_date=billing_period_end),
  unique (organisation_id,idempotency_key),
  unique (organisation_id,membership_id,billing_period_start,billing_period_end)
);

create index if not exists club_manual_membership_payment_allocations_membership_idx
  on public.club_manual_membership_payment_allocations(organisation_id,membership_id,created_at desc);

alter table public.club_manual_membership_payment_receipts enable row level security;
alter table public.club_manual_membership_payment_allocations enable row level security;
revoke all on public.club_manual_membership_payment_receipts,public.club_manual_membership_payment_allocations from public,anon,authenticated;

create or replace function public.club_record_manual_membership_payment_allocation(
  p_organisation_id uuid,p_customer_id uuid,p_membership_id uuid,p_location_id uuid,
  p_method text,p_amount_minor integer,p_receipt_amount_minor integer,p_receipt_date date,
  p_period_start date,p_period_end date,p_external_reference text,p_note text,p_idempotency_key text
) returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare
  m public.club_memberships%rowtype;
  product public.club_products%rowtype;
  receipt public.club_manual_membership_payment_receipts%rowtype;
  allocation public.club_manual_membership_payment_allocations%rowtype;
  actor_role text;
  received_at timestamptz;
  paid_end timestamptz;
  next_period_start date;
  payment_reference text;
  allocated_total bigint;
  expected_amount_minor integer;
  expected_frequency text;
  arrangement_term_conflict boolean:=false;
  coverage_already_present boolean:=false;
  term_due_at timestamptz;
  current_paid_through date;
begin
  if auth.uid() is null or not public.club_capability_allowed(p_organisation_id,auth.uid(),'memberships.manage')
    or not public.club_capability_allowed(p_organisation_id,auth.uid(),'payments.record_cash')
    or not exists(select 1 from public.club_members staff where staff.organisation_id=p_organisation_id
      and staff.user_id=auth.uid() and staff.active and staff.role in ('owner','gym_admin')) then
    raise exception 'Manual membership payment recording is not permitted' using errcode='42501';
  end if;
  payment_reference:=nullif(btrim(p_external_reference),'');
  if p_method not in ('cash','bank_transfer','external_card') or p_amount_minor is null or p_amount_minor<1
    or p_receipt_amount_minor is null or p_receipt_amount_minor<p_amount_minor
    or (p_method='cash' and p_receipt_amount_minor<>p_amount_minor)
    or (p_method in ('bank_transfer','external_card') and payment_reference is null)
    or p_receipt_date is null or p_receipt_date>current_date
    or p_period_start is null or p_period_end is null or p_period_end<p_period_start
    or nullif(btrim(p_note),'') is null or char_length(btrim(p_note)) not between 8 and 500
    or nullif(btrim(p_idempotency_key),'') is null or char_length(btrim(p_idempotency_key)) not between 8 and 200 then
    raise exception 'Enter valid received money, reference, date, membership period and audit note' using errcode='22023';
  end if;
  if not exists(select 1 from public.club_locations l where l.id=p_location_id and l.organisation_id=p_organisation_id
      and l.active and public.club_location_authorized(p_organisation_id,l.id)) then
    raise exception 'Choose an authorised active venue' using errcode='42501';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_organisation_id::text||':manual-membership:'||
    coalesce(p_method,'')||':'||coalesce(lower(payment_reference),btrim(p_idempotency_key)),0));
  select * into allocation from public.club_manual_membership_payment_allocations
    where organisation_id=p_organisation_id and idempotency_key=btrim(p_idempotency_key);
  if found then
    select * into receipt from public.club_manual_membership_payment_receipts where id=allocation.receipt_id;
    if allocation.customer_id<>p_customer_id or allocation.membership_id<>p_membership_id
      or allocation.amount_minor<>p_amount_minor or allocation.billing_period_start<>p_period_start
      or allocation.billing_period_end<>p_period_end or receipt.amount_minor<>p_receipt_amount_minor
      or receipt.method<>p_method or receipt.external_reference is distinct from payment_reference
      or (receipt.payment_received_at at time zone 'Europe/London')::date<>p_receipt_date
      or receipt.evidence_note<>btrim(p_note) then
      raise exception 'This payment retry key is already in use' using errcode='23505';
    end if;
    select * into m from public.club_memberships where id=allocation.membership_id and organisation_id=p_organisation_id;
    return jsonb_build_object('receipt_id',receipt.id,'allocation_id',allocation.id,
      'membership_id',allocation.membership_id,
      'paid_through_date',coalesce(((m.ends_at-interval '1 microsecond') at time zone 'Europe/London')::date,allocation.paid_through_date),
      'allocation_period_end',allocation.billing_period_end,'status','already_recorded');
  end if;

  select * into m from public.club_memberships where id=p_membership_id and organisation_id=p_organisation_id for update;
  if not found or m.status not in ('active','expired') or m.ended_at is not null or m.end_requested_at is not null then
    raise exception 'Choose an active or expired membership that has not been cancelled' using errcode='22023';
  end if;
  if not exists(select 1 from public.club_membership_holders h where h.organisation_id=p_organisation_id
      and h.membership_id=m.id and (h.customer_id=p_customer_id or exists(select 1 from public.club_customers c
        where c.id=p_customer_id and c.organisation_id=p_organisation_id and c.user_id=h.user_id)))
     and not exists(select 1 from public.club_membership_shared_contracts s
       where s.organisation_id=p_organisation_id and s.membership_id=m.id and s.responsible_payer_customer_id=p_customer_id) then
    raise exception 'The membership does not belong to this customer' using errcode='42501';
  end if;
  select * into product from public.club_products where id=m.product_id and organisation_id=p_organisation_id for share;
  if not found or product.kind<>'membership' or product.is_lifetime or product.legacy_import_category is not null then
    raise exception 'This membership requires a separate reviewed payment process' using errcode='22023';
  end if;
  if exists(select 1 from public.club_membership_billing_obligations o where o.organisation_id=p_organisation_id and o.membership_id=m.id) then
    raise exception 'Use the verified billing obligation workflow for this membership' using errcode='55000';
  end if;
  if exists(select 1 from public.club_membership_billing_arrangements a where a.organisation_id=p_organisation_id
      and a.membership_id=m.id and coalesce(a.collection_control,'r12')<>'external') then
    raise exception 'Use the existing R12 payment arrangement; no collection was changed' using errcode='55000';
  end if;
  if m.ends_at is null then raise exception 'The current paid-through date must be reviewed before recording another period' using errcode='22023'; end if;
  next_period_start:=(m.ends_at at time zone 'Europe/London')::date;
  if p_period_start<(m.starts_at at time zone 'Europe/London')::date then
    raise exception 'The selected period starts before this membership' using errcode='22023';
  end if;
  if p_period_start<>next_period_start then
    coverage_already_present:=p_period_end<(m.ends_at at time zone 'Europe/London')::date;
    if not coverage_already_present then
      raise exception 'The selected period must continue from the existing paid-through date or be inside already-covered history' using errcode='22023';
    end if;
  end if;
  if exists(select 1 from public.club_membership_shared_contracts s
      where s.organisation_id=p_organisation_id and s.membership_id=m.id
        and (s.responsible_payer_customer_id is distinct from p_customer_id or s.currency<>'GBP'
          or s.billing_state<>'active'
          or s.agreed_amount_minor<>p_amount_minor
          or ((public.club_next_membership_billing_due(p_period_start::timestamp at time zone 'Europe/London',s.frequency)-interval '1 microsecond') at time zone 'Europe/London')::date<>p_period_end)) then
    raise exception 'Payment does not match this membership household contract' using errcode='22023';
  end if;
  select min(a.amount_minor),min(a.frequency) into expected_amount_minor,expected_frequency
    from public.club_membership_billing_arrangements a
   where a.organisation_id=p_organisation_id and a.membership_id=m.id and a.collection_control='external';
  select count(distinct (a.amount_minor,a.frequency))>1 into arrangement_term_conflict
    from public.club_membership_billing_arrangements a
   where a.organisation_id=p_organisation_id and a.membership_id=m.id and a.collection_control='external';
  if exists(select 1 from public.club_membership_shared_contracts s
      where s.organisation_id=p_organisation_id and s.membership_id=m.id) then
    select s.agreed_amount_minor,s.frequency into expected_amount_minor,expected_frequency
      from public.club_membership_shared_contracts s
     where s.organisation_id=p_organisation_id and s.membership_id=m.id;
  end if;
  if coalesce(expected_frequency,product.billing,'') not in ('weekly','fortnightly','monthly','quarterly','annual') then
    raise exception 'This membership does not have a supported recurring period' using errcode='22023';
  end if;
  term_due_at:=public.club_next_membership_billing_due(p_period_start::timestamp at time zone 'Europe/London',coalesce(expected_frequency,product.billing));
  if term_due_at is null or arrangement_term_conflict or product.currency<>'GBP'
     or coalesce(expected_amount_minor,product.price_minor)<>p_amount_minor
     or ((term_due_at-interval '1 microsecond') at time zone 'Europe/London')::date<>p_period_end then
    raise exception 'Payment amount or period does not match the membership terms' using errcode='22023';
  end if;
  if exists(select 1 from public.club_membership_counter_payments old where old.organisation_id=p_organisation_id
      and old.membership_id=m.id and old.state<>'rejected'
      and old.billing_period_start<=p_period_end and old.billing_period_end>=p_period_start)
    or exists(select 1 from public.club_manual_membership_payment_allocations old where old.organisation_id=p_organisation_id
      and old.membership_id=m.id and old.billing_period_start<=p_period_end and old.billing_period_end>=p_period_start) then
    raise exception 'This membership period already has a payment allocation' using errcode='23505';
  end if;
  if payment_reference is not null and (
    exists(select 1 from public.club_membership_counter_payments old where old.organisation_id=p_organisation_id
      and old.state<>'rejected' and lower(btrim(coalesce(old.external_reference,'')))=lower(payment_reference))
    or exists(select 1 from public.club_membership_billing_payments old where old.organisation_id=p_organisation_id
      and lower(btrim(coalesce(old.provider_reference,'')))=lower(payment_reference))
    or exists(select 1 from public.club_provider_financial_transactions old where old.organisation_id=p_organisation_id
      and lower(btrim(old.provider_transaction_reference))=lower(payment_reference)
      and ((old.provider_type='stripe' and old.event_kind='payment' and old.provider_status='succeeded')
        or (old.provider_type='gocardless' and old.provider_status='paid_out')))
  ) then
    raise exception 'This reference is already recorded in membership payment history' using errcode='23505';
  end if;
  if not exists(select 1 from public.club_locations l where l.id=p_location_id and l.organisation_id=p_organisation_id) then
    raise exception 'The selected venue is not available' using errcode='42501';
  end if;

  received_at:=make_timestamptz(extract(year from p_receipt_date)::integer,extract(month from p_receipt_date)::integer,
    extract(day from p_receipt_date)::integer,12,0,0,'Europe/London');
  if payment_reference is not null then
    if exists(select 1 from public.club_manual_membership_payment_receipts existing
        where existing.organisation_id=p_organisation_id and lower(btrim(existing.external_reference))=lower(payment_reference)
          and existing.method<>p_method) then
      raise exception 'This reference is already attached to a different payment method' using errcode='23505';
    end if;
  end if;
  if payment_reference is not null then
    select * into receipt from public.club_manual_membership_payment_receipts
      where organisation_id=p_organisation_id and lower(btrim(external_reference))=lower(payment_reference) for update;
  end if;
  if receipt.id is not null then
    if receipt.amount_minor<>p_receipt_amount_minor or receipt.currency<>'GBP' or receipt.location_id<>p_location_id
      or (receipt.payment_received_at at time zone 'Europe/London')::date<>p_receipt_date
      or receipt.evidence_note<>btrim(p_note) then
      raise exception 'This payment reference belongs to different receipt evidence' using errcode='23505';
    end if;
  else
    insert into public.club_manual_membership_payment_receipts(organisation_id,location_id,method,amount_minor,currency,
      payment_received_at,external_reference,evidence_note,idempotency_key,recorded_by)
    values(p_organisation_id,p_location_id,p_method,p_receipt_amount_minor,'GBP',received_at,payment_reference,
      btrim(p_note),btrim(p_idempotency_key),auth.uid()) returning * into receipt;
  end if;
  select coalesce(sum(amount_minor),0) into allocated_total from public.club_manual_membership_payment_allocations
    where organisation_id=p_organisation_id and receipt_id=receipt.id;
  if allocated_total+p_amount_minor>receipt.amount_minor then
    raise exception 'Allocations cannot exceed the amount received for this payment' using errcode='22023';
  end if;
  insert into public.club_manual_membership_payment_allocations(organisation_id,receipt_id,membership_id,customer_id,
    amount_minor,billing_period_start,billing_period_end,paid_through_date,idempotency_key,recorded_by)
  values(p_organisation_id,receipt.id,m.id,p_customer_id,p_amount_minor,p_period_start,p_period_end,p_period_end,
    btrim(p_idempotency_key),auth.uid()) returning * into allocation;

  paid_end:=(p_period_end+1)::timestamp at time zone 'Europe/London';
  update public.club_memberships set ends_at=greatest(m.ends_at,paid_end),
    status=case when greatest(m.ends_at,paid_end)>now() then 'active' else 'expired' end
    where id=m.id and organisation_id=p_organisation_id
      and status in ('active','expired') and ended_at is null and end_requested_at is null
      and (ends_at is distinct from greatest(m.ends_at,paid_end)
        or status is distinct from case when greatest(m.ends_at,paid_end)>now() then 'active' else 'expired' end);
  update public.club_entitlement_grants set ends_at=greatest(coalesce(ends_at,paid_end),paid_end)
    where membership_id=m.id and organisation_id=p_organisation_id and ends_at is distinct from greatest(coalesce(ends_at,paid_end),paid_end);
  current_paid_through:=((greatest(m.ends_at,paid_end)-interval '1 microsecond') at time zone 'Europe/London')::date;
  if p_period_end>=current_date then
    insert into public.club_entitlement_grants(user_id,organisation_id,membership_id,entitlement_key,scope,location_ids,
      allowance_quantity,allowance_period,discount_percent,discount_period,discount_max_uses,starts_at,ends_at,source)
    select c.user_id,p_organisation_id,m.id,e.entitlement_key,e.scope,coalesce(e.location_ids,'{}'),e.allowance_quantity,
      e.allowance_period,e.discount_percent,e.discount_period,e.discount_max_uses,m.starts_at,paid_end,m.source
    from public.club_membership_holders h
    join public.club_customers c on c.organisation_id=h.organisation_id and (c.id=h.customer_id or c.user_id=h.user_id)
    join public.club_members cm on cm.organisation_id=p_organisation_id and cm.user_id=c.user_id and cm.active
    join auth.users u on u.id=c.user_id and (u.email_confirmed_at is not null or u.phone_confirmed_at is not null)
    join public.club_product_entitlements e on e.product_id=m.product_id and e.organisation_id=p_organisation_id
    where h.membership_id=m.id and h.organisation_id=p_organisation_id and c.user_id is not null
      and not exists(select 1 from public.club_entitlement_grants existing where existing.user_id=c.user_id
        and existing.organisation_id=p_organisation_id and existing.membership_id=m.id and existing.entitlement_key=e.entitlement_key);
  end if;
  select role into actor_role from public.club_members where organisation_id=p_organisation_id and user_id=auth.uid() and active;
  insert into public.club_audit_events(organisation_id,actor_user_id,actor_role,action,target_type,target_id,
    location_id,reason,metadata)
  values(p_organisation_id,auth.uid(),actor_role,'membership.manual_payment_allocated','membership',m.id,p_location_id,
    btrim(p_note),jsonb_build_object('receipt_id',receipt.id,'allocation_id',allocation.id,'method',p_method,
      'amount_minor',p_amount_minor,'receipt_amount_minor',receipt.amount_minor,'currency','GBP','external_reference',payment_reference,
      'payment_received_at',received_at,'billing_period_start',p_period_start,'billing_period_end',p_period_end,
      'paid_through_date',p_period_end,'idempotency_key',p_idempotency_key));
  return jsonb_build_object('receipt_id',receipt.id,'allocation_id',allocation.id,'membership_id',m.id,
    'paid_through_date',current_paid_through,'allocation_period_end',p_period_end,'status','recorded');
end $$;

create or replace function public.club_get_membership_management_detail(p_organisation_id uuid,p_membership_id uuid)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public as $$
declare m public.club_memberships%rowtype; p public.club_products%rowtype; arrangement jsonb; shared jsonb; history jsonb;
begin
  if auth.uid() is null or not public.club_capability_allowed(p_organisation_id,auth.uid(),'memberships.manage') then
    raise exception 'Membership management is not permitted' using errcode='42501';
  end if;
  select * into m from public.club_memberships where id=p_membership_id and organisation_id=p_organisation_id;
  if not found then raise exception 'Membership is not available' using errcode='P0002'; end if;
  select * into p from public.club_products where id=m.product_id and organisation_id=p_organisation_id;
  select to_jsonb(a)-'provider_customer_reference' into arrangement from public.club_membership_billing_arrangements a
    where a.membership_id=m.id and a.organisation_id=p_organisation_id order by a.created_at desc limit 1;
  select jsonb_build_object('responsible_payer_customer_id',s.responsible_payer_customer_id,
      'responsible_payer_name',c.display_name,
      'amount_minor',s.agreed_amount_minor,'currency',s.currency,'frequency',s.frequency,
      'billing_state',s.billing_state,'paid_through_date',s.paid_through_date)
    into shared from public.club_membership_shared_contracts s
    left join public.club_customers c on c.id=s.responsible_payer_customer_id and c.organisation_id=s.organisation_id
   where s.membership_id=m.id and s.organisation_id=p_organisation_id;
  select coalesce(jsonb_agg(x.item order by x.occurred_at desc),'[]'::jsonb) into history from (
    select jsonb_build_object('id',cp.id,'kind','counter','method',cp.method,'state',cp.state,'amount_minor',cp.amount_minor,
      'currency',cp.currency,'payment_received_at',cp.payment_received_at,'external_reference',cp.external_reference,
      'billing_period_start',cp.billing_period_start,'billing_period_end',cp.billing_period_end,
      'paid_through_date',cp.paid_through_date,'recorded_by',cp.initiated_by,'verified_by',cp.verified_by,
      'verified_at',cp.verified_at,'evidence_note',cp.evidence_note) item,cp.payment_received_at occurred_at
    from public.club_membership_counter_payments cp where cp.organisation_id=p_organisation_id and cp.membership_id=m.id
    union all
    select jsonb_build_object('id',pay.id,'kind','billing','method',o.payment_method_family,'state',o.state,
      'amount_minor',pay.amount_minor,'currency',pay.currency,'payment_received_at',coalesce(pay.receipt_date::timestamptz,pay.occurred_at),
      'external_reference',pay.provider_reference,'billing_period_start',pay.billing_period_start,
      'billing_period_end',pay.billing_period_end,'paid_through_date',pay.paid_through_date,
      'recorded_by',pay.recorded_by,'verified_by',null,'verified_at',null,'evidence_note',pay.verification_note) item,
      coalesce(pay.occurred_at,pay.created_at) occurred_at
    from public.club_membership_billing_obligations o join public.club_membership_billing_payments pay
      on pay.obligation_id=o.id and pay.organisation_id=o.organisation_id
    where o.organisation_id=p_organisation_id and o.membership_id=m.id
    union all
    select jsonb_build_object('id',a.id,'kind','manual_allocation','method',r.method,'state','confirmed',
      'amount_minor',a.amount_minor,'currency',r.currency,'payment_received_at',r.payment_received_at,
      'external_reference',r.external_reference,'billing_period_start',a.billing_period_start,
      'billing_period_end',a.billing_period_end,'paid_through_date',a.paid_through_date,
      'recorded_by',a.recorded_by,'verified_by',a.recorded_by,'verified_at',a.created_at,'evidence_note',r.evidence_note,
      'receipt_id',r.id,'receipt_amount_minor',r.amount_minor) item,r.payment_received_at occurred_at
    from public.club_manual_membership_payment_allocations a
    join public.club_manual_membership_payment_receipts r on r.id=a.receipt_id and r.organisation_id=a.organisation_id
    where a.organisation_id=p_organisation_id and a.membership_id=m.id
  ) x;
  return jsonb_build_object('id',m.id,'product_id',m.product_id,'product_name',p.name,'product_kind',p.kind,
    'billing',p.billing,'is_lifetime',p.is_lifetime,'status',m.status,'starts_at',m.starts_at,'ends_at',m.ends_at,
    'source',m.source,'migration_metadata',m.migration_metadata,'billing_arrangement',arrangement,'payments',history,
    'shared_contract',shared is not null,'shared_contract_terms',shared,
    'has_billing_obligation',exists(select 1 from public.club_membership_billing_obligations o where o.membership_id=m.id
      and o.organisation_id=p_organisation_id));
end $$;

create or replace function public.club_list_member_membership_management_details(p_organisation_id uuid,p_customer_id uuid)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public as $$
declare details jsonb;
begin
  if auth.uid() is null or not public.club_capability_allowed(p_organisation_id,auth.uid(),'memberships.manage')
    or not exists(select 1 from public.club_customers c where c.id=p_customer_id and c.organisation_id=p_organisation_id) then
    raise exception 'Membership management details are not permitted' using errcode='42501';
  end if;
  select coalesce(jsonb_agg(public.club_get_membership_management_detail(p_organisation_id,m.id)
    order by m.starts_at desc,m.id),'[]'::jsonb) into details
  from public.club_memberships m
  where m.organisation_id=p_organisation_id and exists(select 1 from public.club_membership_holders h
    where h.organisation_id=p_organisation_id and h.membership_id=m.id
      and (h.customer_id=p_customer_id or exists(select 1 from public.club_customers holder
        where holder.id=p_customer_id and holder.organisation_id=p_organisation_id and holder.user_id=h.user_id)));
  return details;
end $$;

revoke all on function public.club_record_manual_membership_payment_allocation(uuid,uuid,uuid,uuid,text,integer,integer,date,date,date,text,text,text) from public,anon,authenticated;
grant execute on function public.club_record_manual_membership_payment_allocation(uuid,uuid,uuid,uuid,text,integer,integer,date,date,date,text,text,text) to authenticated;
revoke all on function public.club_get_membership_management_detail(uuid,uuid) from public,anon,authenticated;
grant execute on function public.club_get_membership_management_detail(uuid,uuid) to authenticated;
revoke all on function public.club_list_member_membership_management_details(uuid,uuid) from public,anon,authenticated;
grant execute on function public.club_list_member_membership_management_details(uuid,uuid) to authenticated;

-- Finance history emits each manual receipt once. Its allocation detail stays
-- nested under the receipt, so a split household payment is never added twice.
create or replace function public.club_list_finance_membership_cash_receipts_secure(
  p_organisation_id uuid,p_from timestamptz,p_to timestamptz,p_location_id uuid default null,p_limit integer default 3000
) returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public as $$
declare result jsonb;
begin
  if auth.uid() is null or not public.club_capability_allowed(p_organisation_id,auth.uid(),'finance.view')
     or p_from is null or p_to<=p_from or p_to-p_from>interval '367 days'
     or p_limit is null or p_limit<1 or p_limit>3000 then
    raise exception 'Membership payment Finance access is not permitted' using errcode='42501';
  end if;
  if not exists(select 1 from public.club_organisations o where o.id=p_organisation_id and o.active and lower(o.slug)='madhouse-gym') then
    raise exception 'Membership payment Finance report is not configured for this organisation' using errcode='42501';
  end if;
  if p_location_id is not null and not exists(select 1 from public.club_locations l
      where l.id=p_location_id and l.organisation_id=p_organisation_id and l.active
        and (public.club_location_authorized(p_organisation_id,l.id) or public.club_has_active_role(p_organisation_id,array['owner','gym_admin']))) then
    raise exception 'Membership payment Finance location is outside authorised scope' using errcode='42501';
  end if;
  with receipt_rows as (
    select bp.id,bp.amount_minor,bp.currency,bp.occurred_at finance_date,bp.occurred_at,
      c.display_name member_name,null::text location_name,'cash'::text payment_method,
      'Membership cash settlement'::text source,'[]'::jsonb allocations
    from public.club_membership_billing_payments bp
    join public.club_membership_billing_obligations o on o.id=bp.obligation_id and o.organisation_id=bp.organisation_id
    left join public.club_customers c on c.id=o.customer_id and c.organisation_id=o.organisation_id
    where bp.organisation_id=p_organisation_id and o.payment_method_family='cash' and o.state in ('paid','recovered')
      and bp.provider_reference like 'staff-cash:%' and bp.currency='GBP' and p_location_id is null
      and bp.occurred_at>=p_from and bp.occurred_at<p_to
    union all
    select r.id,r.amount_minor,r.currency,r.payment_received_at,r.payment_received_at,
      (select string_agg(distinct c.display_name,', ' order by c.display_name)
       from public.club_manual_membership_payment_allocations a
       join public.club_membership_holders h on h.membership_id=a.membership_id and h.organisation_id=a.organisation_id
       left join public.club_customers c on c.organisation_id=h.organisation_id and (c.id=h.customer_id or c.user_id=h.user_id)
       where a.receipt_id=r.id and a.organisation_id=r.organisation_id),
      l.name,r.method,'Manually recorded membership payment',
      coalesce((select jsonb_agg(jsonb_build_object('membership_id',a.membership_id,'customer_id',a.customer_id,
        'member_name',(select string_agg(distinct covered.display_name,', ' order by covered.display_name)
          from public.club_membership_holders h
          left join public.club_customers covered on covered.organisation_id=h.organisation_id and (covered.id=h.customer_id or covered.user_id=h.user_id)
          where h.membership_id=a.membership_id and h.organisation_id=a.organisation_id),
        'amount_minor',a.amount_minor,'billing_period_start',a.billing_period_start,
        'billing_period_end',a.billing_period_end,'paid_through_date',a.paid_through_date) order by a.created_at,a.id)
        from public.club_manual_membership_payment_allocations a
        left join public.club_customers c on c.id=a.customer_id and c.organisation_id=a.organisation_id
        where a.receipt_id=r.id and a.organisation_id=r.organisation_id),'[]'::jsonb)
    from public.club_manual_membership_payment_receipts r
    join public.club_locations l on l.id=r.location_id and l.organisation_id=r.organisation_id
    where r.organisation_id=p_organisation_id and r.currency='GBP' and r.payment_received_at>=p_from and r.payment_received_at<p_to
      and (p_location_id is null or r.location_id=p_location_id)
      and (r.external_reference is null or not exists(select 1 from public.club_provider_financial_transactions t
        where t.organisation_id=r.organisation_id and lower(btrim(t.provider_transaction_reference))=lower(btrim(r.external_reference))
          and ((t.provider_type='stripe' and t.event_kind='payment' and t.provider_status='succeeded')
            or (t.provider_type='gocardless' and t.provider_status='paid_out'))))
  )
  select jsonb_build_object('total_count',(select count(*) from receipt_rows),'transactions',coalesce((
    select jsonb_agg(to_jsonb(q) order by q.finance_date desc,q.id)
    from (select * from receipt_rows order by finance_date desc,id limit p_limit) q),'[]'::jsonb)) into result;
  return result;
end $$;
alter function public.club_list_finance_membership_cash_receipts_secure(uuid,timestamptz,timestamptz,uuid,integer) owner to postgres;
revoke all on function public.club_list_finance_membership_cash_receipts_secure(uuid,timestamptz,timestamptz,uuid,integer) from public,anon,authenticated,service_role;
grant execute on function public.club_list_finance_membership_cash_receipts_secure(uuid,timestamptz,timestamptz,uuid,integer) to authenticated;

commit;
