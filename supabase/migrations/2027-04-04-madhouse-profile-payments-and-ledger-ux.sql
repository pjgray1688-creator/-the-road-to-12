begin;

-- Keep payment history compatible with the installed billing-payment row shape.
-- Optional fields are read from the row JSON so deployments that lack those
-- columns still compile and return the obligation's coverage window.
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
      'responsible_payer_name',c.display_name,'amount_minor',s.agreed_amount_minor,'currency',s.currency,
      'frequency',s.frequency,'billing_state',s.billing_state,'paid_through_date',s.paid_through_date)
    into shared from public.club_membership_shared_contracts s
    left join public.club_customers c on c.id=s.responsible_payer_customer_id and c.organisation_id=s.organisation_id
   where s.membership_id=m.id and s.organisation_id=p_organisation_id;
  select coalesce(jsonb_agg(x.item order by x.occurred_at desc),'[]'::jsonb) into history from (
    select jsonb_build_object('id',cp.id,'kind','counter','method',cp.method,'state',cp.state,'amount_minor',cp.amount_minor,
      'currency',cp.currency,'payment_received_at',cp.payment_received_at,'external_reference',cp.external_reference,
      'billing_period_start',nullif(to_jsonb(cp)->>'billing_period_start','')::date,
      'billing_period_end',nullif(to_jsonb(cp)->>'billing_period_end','')::date,
      'paid_through_date',nullif(to_jsonb(cp)->>'paid_through_date','')::date,
      'recorded_by',nullif(to_jsonb(cp)->>'initiated_by','')::uuid,
      'verified_by',nullif(to_jsonb(cp)->>'verified_by','')::uuid,
      'verified_at',nullif(to_jsonb(cp)->>'verified_at','')::timestamptz,
      'evidence_note',to_jsonb(cp)->>'evidence_note') item,cp.payment_received_at occurred_at
    from public.club_membership_counter_payments cp where cp.organisation_id=p_organisation_id and cp.membership_id=m.id
    union all
    select jsonb_build_object('id',pay.id,'kind','billing','method',o.payment_method_family,'state',o.state,
      'amount_minor',pay.amount_minor,'currency',pay.currency,
      'payment_received_at',coalesce(nullif(to_jsonb(pay)->>'receipt_date','')::timestamptz,pay.occurred_at),
      'external_reference',pay.provider_reference,
      'billing_period_start',coalesce(nullif(to_jsonb(pay)->>'billing_period_start','')::date,((o.coverage_start_at at time zone 'Europe/London')::date)),
      'billing_period_end',coalesce(nullif(to_jsonb(pay)->>'billing_period_end','')::date,((o.coverage_end_at at time zone 'Europe/London')::date-1)),
      'paid_through_date',coalesce(nullif(to_jsonb(pay)->>'paid_through_date','')::date,((o.coverage_end_at at time zone 'Europe/London')::date-1)),
      'recorded_by',nullif(to_jsonb(pay)->>'recorded_by','')::uuid,'verified_by',null,'verified_at',null,
      'evidence_note',to_jsonb(pay)->>'verification_note') item,coalesce(pay.occurred_at,pay.created_at) occurred_at
    from public.club_membership_billing_obligations o join public.club_membership_billing_payments pay
      on pay.obligation_id=o.id and pay.organisation_id=o.organisation_id
    where o.organisation_id=p_organisation_id and o.membership_id=m.id
    union all
    select jsonb_build_object('id',a.id,'kind','manual_allocation','method',r.method,'state','confirmed',
      'amount_minor',a.amount_minor,'currency',r.currency,'payment_received_at',r.payment_received_at,
      'external_reference',r.external_reference,'billing_period_start',a.billing_period_start,
      'billing_period_end',a.billing_period_end,'paid_through_date',a.paid_through_date,
      'recorded_by',a.recorded_by,'verified_by',a.recorded_by,'verified_at',a.created_at,'evidence_note',r.evidence_note,
      'receipt_id',r.id,'receipt_amount_minor',r.amount_minor,
      'receipt_allocated_minor',(select coalesce(sum(allocated.amount_minor),0) from public.club_manual_membership_payment_allocations allocated
        where allocated.organisation_id=r.organisation_id and allocated.receipt_id=r.id),
      'receipt_remaining_minor',r.amount_minor-(select coalesce(sum(allocated.amount_minor),0) from public.club_manual_membership_payment_allocations allocated
        where allocated.organisation_id=r.organisation_id and allocated.receipt_id=r.id)) item,r.payment_received_at occurred_at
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

revoke all on function public.club_get_membership_management_detail(uuid,uuid) from public,anon,authenticated;
grant execute on function public.club_get_membership_management_detail(uuid,uuid) to authenticated;

create or replace function public.club_record_manual_membership_payment_allocation(
  p_organisation_id uuid,p_customer_id uuid,p_membership_id uuid,p_location_id uuid,
  p_method text,p_amount_minor integer,p_receipt_amount_minor integer,p_receipt_date date,
  p_period_start date,p_period_end date,p_external_reference text,p_note text,p_idempotency_key text,p_existing_receipt_id uuid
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
  selected_receipt_id uuid:=p_existing_receipt_id;
  allocated_total bigint;
  expected_amount_minor integer;
  expected_frequency text;
  resolved_frequency text;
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
    or p_receipt_date is null or p_receipt_date>current_date
    or p_period_start is null or p_period_end is null or p_period_end<p_period_start
    or nullif(btrim(p_note),'') is null or char_length(btrim(p_note)) not between 8 and 500
    or nullif(btrim(p_idempotency_key),'') is null or char_length(btrim(p_idempotency_key)) not between 8 and 200 then
    raise exception 'Enter valid received money, reference, date, membership period and audit note' using errcode='22023';
  end if;
  if payment_reference is not null and lower(payment_reference) in ('unknown','n/a','none','not provided','no reference') then
    raise exception 'Leave the reference blank when no external reference was supplied' using errcode='22023';
  end if;
  if payment_reference is null and selected_receipt_id is null and exists(
    select 1 from public.club_manual_membership_payment_receipts existing
    where existing.organisation_id=p_organisation_id and existing.external_reference is null
      and existing.idempotency_key<>btrim(p_idempotency_key)
      and existing.method=p_method and existing.amount_minor=p_receipt_amount_minor
      and existing.location_id=p_location_id and existing.evidence_note=btrim(p_note)
      and (existing.payment_received_at at time zone 'Europe/London')::date=p_receipt_date
  ) then
    raise exception 'A matching receipt already exists; select it and allocate its remaining balance' using errcode='23505';
  end if;
  if not exists(select 1 from public.club_locations l where l.id=p_location_id and l.organisation_id=p_organisation_id
      and l.active and public.club_location_authorized(p_organisation_id,l.id)) then
    raise exception 'Choose an authorised active venue' using errcode='42501';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_organisation_id::text||':manual-membership:'||
    coalesce(p_method,'')||':'||coalesce(p_existing_receipt_id::text,lower(payment_reference),btrim(p_idempotency_key)),0));
  select * into allocation from public.club_manual_membership_payment_allocations
    where organisation_id=p_organisation_id and idempotency_key=btrim(p_idempotency_key);
  if found then
    select * into receipt from public.club_manual_membership_payment_receipts where id=allocation.receipt_id;
    if allocation.customer_id<>p_customer_id or allocation.membership_id<>p_membership_id
      or allocation.amount_minor<>p_amount_minor or allocation.billing_period_start<>p_period_start
      or allocation.billing_period_end<>p_period_end or receipt.amount_minor<>p_receipt_amount_minor
      or receipt.method<>p_method or (selected_receipt_id is not null and receipt.id<>selected_receipt_id)
      or (selected_receipt_id is null and receipt.external_reference is distinct from payment_reference)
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
  resolved_frequency:=coalesce(expected_frequency,
    case when lower(btrim(product.name)) in ('standard monthly','concession monthly','off peak') then 'monthly' end,
    product.billing);
  if coalesce(resolved_frequency,'') not in ('weekly','fortnightly','monthly','quarterly','annual') then
    raise exception 'This membership does not have a supported recurring period' using errcode='22023';
  end if;
  term_due_at:=public.club_next_membership_billing_due(p_period_start::timestamp at time zone 'Europe/London',resolved_frequency);
  if term_due_at is null or arrangement_term_conflict or product.currency<>'GBP'
     or coalesce(expected_amount_minor,product.price_minor)<>p_amount_minor
     or ((term_due_at-interval '1 microsecond') at time zone 'Europe/London')::date<>p_period_end then
    raise exception 'Payment amount or period does not match the membership terms' using errcode='22023';
  end if;
  if exists(select 1 from public.club_membership_counter_payments old where old.organisation_id=p_organisation_id
      and old.membership_id=m.id and old.state<>'rejected'
      and nullif(to_jsonb(old)->>'billing_period_start','')::date<=p_period_end
      and nullif(to_jsonb(old)->>'billing_period_end','')::date>=p_period_start)
    or exists(select 1 from public.club_manual_membership_payment_allocations old where old.organisation_id=p_organisation_id
      and old.membership_id=m.id and old.billing_period_start<=p_period_end and old.billing_period_end>=p_period_start) then
    raise exception 'This membership period already has a payment allocation' using errcode='23505';
  end if;
  if payment_reference is not null and selected_receipt_id is null and (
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
  if selected_receipt_id is not null then
    select * into receipt from public.club_manual_membership_payment_receipts
      where organisation_id=p_organisation_id and id=selected_receipt_id for update;
    if not found then raise exception 'Select an existing verified receipt' using errcode='22023'; end if;
    payment_reference:=receipt.external_reference;
  elsif payment_reference is not null then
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
    join auth.users u on u.id=c.user_id and (u.email_confirmed_at is not null or nullif(to_jsonb(u)->>'phone_confirmed_at','') is not null)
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

revoke all on function public.club_record_manual_membership_payment_allocation(uuid,uuid,uuid,uuid,text,integer,integer,date,date,date,text,text,text,uuid) from public,anon,authenticated;
grant execute on function public.club_record_manual_membership_payment_allocation(uuid,uuid,uuid,uuid,text,integer,integer,date,date,date,text,text,text,uuid) to authenticated;

create or replace function public.club_list_available_manual_membership_payment_receipts(p_organisation_id uuid)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public as $$
declare result jsonb;
begin
  if auth.uid() is null or not public.club_capability_allowed(p_organisation_id,auth.uid(),'memberships.manage')
    or not public.club_capability_allowed(p_organisation_id,auth.uid(),'payments.record_cash')
    or not exists(select 1 from public.club_members staff where staff.organisation_id=p_organisation_id
      and staff.user_id=auth.uid() and staff.active and staff.role in ('owner','gym_admin')) then
    raise exception 'Manual payment receipts are not available' using errcode='42501';
  end if;
  select coalesce(jsonb_agg(jsonb_build_object(
    'id',r.id,'method',r.method,'amount_minor',r.amount_minor,'currency',r.currency,
    'payment_received_at',r.payment_received_at,'external_reference',r.external_reference,
    'evidence_note',r.evidence_note,'allocated_minor',r.allocated_minor,
    'remaining_minor',r.amount_minor-r.allocated_minor,'location_id',r.location_id
  ) order by r.payment_received_at desc,r.id),'[]'::jsonb) into result
  from (
    select r.*,coalesce(a.allocated_minor,0) allocated_minor
    from public.club_manual_membership_payment_receipts r
    left join lateral (select sum(x.amount_minor)::integer allocated_minor
      from public.club_manual_membership_payment_allocations x
      where x.organisation_id=r.organisation_id and x.receipt_id=r.id) a on true
    where r.organisation_id=p_organisation_id and r.currency='GBP'
      and coalesce(a.allocated_minor,0)<r.amount_minor
    order by r.payment_received_at desc,r.id limit 100
  ) r;
  return result;
end $$;
revoke all on function public.club_list_available_manual_membership_payment_receipts(uuid) from public,anon,authenticated;
grant execute on function public.club_list_available_manual_membership_payment_receipts(uuid) to authenticated;

create table if not exists public.club_member_staff_notes (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.club_organisations(id) on delete cascade,
  customer_id uuid not null,
  category text not null check (category in ('general','membership','payment','access','follow_up')),
  body text not null check (char_length(btrim(body)) between 1 and 4000),
  pinned boolean not null default false,
  created_by uuid not null references auth.users(id) on delete restrict,
  updated_by uuid not null references auth.users(id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (customer_id,organisation_id) references public.club_customers(id,organisation_id) on delete restrict
);
create index if not exists club_member_staff_notes_timeline_idx
  on public.club_member_staff_notes(organisation_id,customer_id,pinned desc,created_at desc);
alter table public.club_member_staff_notes enable row level security;
revoke all on public.club_member_staff_notes from public,anon,authenticated;

create table if not exists public.club_member_staff_note_revisions (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.club_organisations(id) on delete cascade,
  note_id uuid not null references public.club_member_staff_notes(id) on delete restrict,
  revision integer not null check (revision>0),
  category text not null,
  body text not null,
  pinned boolean not null,
  changed_by uuid not null references auth.users(id) on delete restrict,
  changed_at timestamptz not null default now(),
  unique(note_id,revision)
);
alter table public.club_member_staff_note_revisions enable row level security;
revoke all on public.club_member_staff_note_revisions from public,anon,authenticated;

create or replace function public.club_capture_member_staff_note_revision()
returns trigger language plpgsql security definer set search_path=pg_catalog,public as $$
begin
  insert into public.club_member_staff_note_revisions(organisation_id,note_id,revision,category,body,pinned,changed_by)
  values(new.organisation_id,new.id,coalesce((select max(r.revision)+1 from public.club_member_staff_note_revisions r where r.note_id=new.id),1),
    new.category,new.body,new.pinned,new.updated_by);
  return new;
end $$;
drop trigger if exists club_member_staff_note_revision on public.club_member_staff_notes;
create trigger club_member_staff_note_revision after insert or update of category,body,pinned,updated_by
on public.club_member_staff_notes for each row execute function public.club_capture_member_staff_note_revision();

create or replace function public.club_get_member_staff_notes(p_organisation_id uuid,p_customer_id uuid)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public as $$
declare result jsonb;
begin
  if auth.uid() is null or not public.club_capability_allowed(p_organisation_id,auth.uid(),'members.view')
    or not exists(select 1 from public.club_members staff where staff.organisation_id=p_organisation_id and staff.user_id=auth.uid()
      and staff.active and staff.role in ('owner','gym_admin','gym_staff','trainer')) then
    raise exception 'Staff notes are not available' using errcode='42501';
  end if;
  select coalesce(jsonb_agg(to_jsonb(n)||jsonb_build_object('created_by_name',(select c.display_name from public.club_customers c where c.organisation_id=n.organisation_id and c.user_id=n.created_by limit 1),
    'updated_by_name',(select c.display_name from public.club_customers c where c.organisation_id=n.organisation_id and c.user_id=n.updated_by limit 1),
    'revision_count',coalesce(r.revision_count,0),'revision_history',coalesce(r.revision_history,'[]'::jsonb))
    order by n.pinned desc,n.created_at desc),'[]'::jsonb) into result
  from public.club_member_staff_notes n
  left join lateral (select count(*)::integer revision_count,
      jsonb_agg(jsonb_build_object('revision',x.revision,'category',x.category,'body',x.body,'pinned',x.pinned,
        'changed_by',x.changed_by,'changed_by_name',(select c.display_name from public.club_customers c where c.organisation_id=x.organisation_id and c.user_id=x.changed_by limit 1),
        'changed_at',x.changed_at) order by x.revision desc) revision_history
    from public.club_member_staff_note_revisions x where x.note_id=n.id) r on true
  where n.organisation_id=p_organisation_id and n.customer_id=p_customer_id;
  return result;
end $$;
revoke all on function public.club_get_member_staff_notes(uuid,uuid) from public,anon,authenticated;
grant execute on function public.club_get_member_staff_notes(uuid,uuid) to authenticated;

create or replace function public.club_save_member_staff_note(
  p_organisation_id uuid,p_customer_id uuid,p_note_id uuid,p_category text,p_body text,p_pinned boolean
) returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare result public.club_member_staff_notes%rowtype;
begin
  if auth.uid() is null or not public.club_capability_allowed(p_organisation_id,auth.uid(),'memberships.manage')
    or not exists(select 1 from public.club_members staff where staff.organisation_id=p_organisation_id and staff.user_id=auth.uid()
      and staff.active and staff.role in ('owner','gym_admin','gym_staff','trainer')) then
    raise exception 'Staff note editing is not permitted' using errcode='42501';
  end if;
  if not exists(select 1 from public.club_customers c where c.id=p_customer_id and c.organisation_id=p_organisation_id)
    or p_category not in ('general','membership','payment','access','follow_up')
    or nullif(btrim(p_body),'') is null or char_length(btrim(p_body))>4000 then
    raise exception 'Enter a valid staff note' using errcode='22023';
  end if;
  if p_note_id is null then
    insert into public.club_member_staff_notes(organisation_id,customer_id,category,body,pinned,created_by,updated_by)
    values(p_organisation_id,p_customer_id,p_category,btrim(p_body),coalesce(p_pinned,false),auth.uid(),auth.uid()) returning * into result;
  else
    update public.club_member_staff_notes set category=p_category,body=btrim(p_body),pinned=coalesce(p_pinned,false),
      updated_by=auth.uid(),updated_at=now()
    where id=p_note_id and organisation_id=p_organisation_id and customer_id=p_customer_id returning * into result;
    if not found then raise exception 'Staff note is not available for this member' using errcode='P0002'; end if;
  end if;
  return to_jsonb(result);
end $$;
revoke all on function public.club_save_member_staff_note(uuid,uuid,uuid,text,text,boolean) from public,anon,authenticated;
grant execute on function public.club_save_member_staff_note(uuid,uuid,uuid,text,text,boolean) to authenticated;

create or replace function public.club_get_member_profile_audit_activity(p_organisation_id uuid,p_customer_id uuid)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public as $$
declare result jsonb;
begin
  if auth.uid() is null or not public.club_capability_allowed(p_organisation_id,auth.uid(),'members.view')
    or not exists(select 1 from public.club_members staff where staff.organisation_id=p_organisation_id and staff.user_id=auth.uid()
      and staff.active and staff.role in ('owner','gym_admin','gym_staff','trainer')) then
    raise exception 'Member activity is not available' using errcode='42501';
  end if;
  if not exists(select 1 from public.club_customers c where c.id=p_customer_id and c.organisation_id=p_organisation_id) then
    raise exception 'Member activity is not available' using errcode='P0002';
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('id',e.id,'at',e.created_at,'action',e.action,
    'target_type',e.target_type,'reason',e.reason,'metadata',e.metadata,
    'actor_name',(select c.display_name from public.club_customers c where c.organisation_id=e.organisation_id and c.user_id=e.actor_user_id limit 1))
    order by e.created_at desc),'[]'::jsonb) into result
  from (select * from public.club_audit_events e
    where e.organisation_id=p_organisation_id
      and (e.target_id=p_customer_id or exists(select 1 from public.club_membership_holders h
        join public.club_memberships m on m.id=h.membership_id and m.organisation_id=h.organisation_id
        where h.organisation_id=p_organisation_id and m.id=e.target_id
          and (h.customer_id=p_customer_id or exists(select 1 from public.club_customers c where c.id=p_customer_id and c.user_id=h.user_id))))
      and (e.action like 'membership.%' or e.action like 'payment.%' or e.action like 'member.%' or e.target_type in ('membership','customer'))
    order by e.created_at desc limit 100) e;
  return result;
end $$;
revoke all on function public.club_get_member_profile_audit_activity(uuid,uuid) from public,anon,authenticated;
grant execute on function public.club_get_member_profile_audit_activity(uuid,uuid) to authenticated;

notify pgrst, 'reload schema';
commit;
