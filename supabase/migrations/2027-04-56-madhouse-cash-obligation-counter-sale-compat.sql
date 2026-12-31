-- Permit staff cash settlement for counter-sale schedules created by 04-49.
-- That migration stores provider_type=cash and payment_method_family=other;
-- the earlier verified cash settlement functions accepted only family=cash.
-- This forward correction updates no member or payment rows.
begin;
set local lock_timeout='5s';

-- Production can be missing evidence fields added by earlier cash-payment
-- migrations. Add only the nullable evidence columns required by these RPCs;
-- existing financial rows are deliberately left untouched.
alter table public.club_membership_billing_payments
  add column if not exists receipt_date date,
  add column if not exists billing_period_start date,
  add column if not exists billing_period_end date,
  add column if not exists paid_through_date date,
  add column if not exists recorded_by uuid references auth.users(id) on delete restrict,
  add column if not exists verification_note text;

-- Revoke the older callable shape only if it is present. Its permissions are
-- reset after the compatibility wrapper below is installed.
do $legacy_revoke$
begin
  if to_regprocedure('public.club_record_verified_membership_cash_payment(uuid,uuid,uuid,integer,text,text,date,date,text)') is not null then
    execute 'revoke all on function public.club_record_verified_membership_cash_payment(uuid,uuid,uuid,integer,text,text,date,date,text) from public,anon,authenticated';
  end if;
end;
$legacy_revoke$;

do $preflight$
begin
  if to_regprocedure('public.club_record_membership_cash_payment(uuid,uuid,uuid,integer,text,text)') is null
     or not exists(select 1 from information_schema.columns where table_schema='public' and table_name='club_membership_billing_obligations' and column_name='provider_type')
     or not exists(select 1 from information_schema.columns where table_schema='public' and table_name='club_membership_billing_arrangements' and column_name='provider_type') then
    raise exception 'Cash obligation compatibility prerequisites are missing';
  end if;
end;
$preflight$;

create or replace function public.club_record_membership_cash_payment(
  p_organisation_id uuid,p_obligation_id uuid,p_location_id uuid,p_amount_minor integer,p_currency text,p_idempotency_key text
) returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare o public.club_membership_billing_obligations%rowtype;
  a public.club_membership_billing_arrangements%rowtype;
  pay public.club_membership_billing_payments%rowtype;
  membership_row public.club_memberships%rowtype;
  product_billing text;
  product_duration_days integer;
  next_due timestamptz;
  next_period text;
begin
  if auth.uid() is null or not public.club_capability_allowed(p_organisation_id,auth.uid(),'payments.record_cash') then
    raise exception 'Membership cash payment is not permitted' using errcode='42501';
  end if;
  if p_location_id is null
    or not exists(select 1 from public.club_locations where id=p_location_id and organisation_id=p_organisation_id and active)
    or not public.club_location_authorized(p_organisation_id,p_location_id) then
    raise exception 'A physical authorised location is required' using errcode='42501';
  end if;
  if nullif(btrim(p_idempotency_key),'') is null or p_amount_minor<=0 or p_currency !~ '^[A-Z]{3}$' then
    raise exception 'Invalid membership cash payment' using errcode='22023';
  end if;
  select * into pay from public.club_membership_billing_payments
  where organisation_id=p_organisation_id and provider_event_key=p_idempotency_key;
  if found then return to_jsonb(pay); end if;
  select * into o from public.club_membership_billing_obligations
  where id=p_obligation_id and organisation_id=p_organisation_id for update;
  if not found or (o.payment_method_family<>'cash' and o.provider_type<>'cash') or o.state in ('paid','recovered','cancelled','waived')
    or p_amount_minor<>o.amount_minor or p_currency<>o.currency then
    raise exception 'Cash amount does not match an outstanding membership obligation' using errcode='22023';
  end if;
  insert into public.club_membership_billing_payments(
    organisation_id,obligation_id,amount_minor,currency,provider_reference,provider_event_key
  ) values(p_organisation_id,o.id,p_amount_minor,p_currency,'staff-cash:'||p_idempotency_key,p_idempotency_key)
  returning * into pay;
  update public.club_membership_billing_obligations
  set state=case when state in ('failed','grace','retry_scheduled','overdue') then 'recovered' else 'paid' end,
      last_paid_at=now(),last_payment_reference=pay.id::text,failure_reason=null,grace_started_at=null,
      recovery_exhausted_at=null,updated_at=now()
  where id=o.id;
  select * into a from public.club_membership_billing_arrangements
  where id=o.arrangement_id and organisation_id=o.organisation_id for update;
  select membership_record.* into membership_row
  from public.club_memberships membership_record
  join public.club_products product_record on product_record.id=membership_record.product_id and product_record.organisation_id=membership_record.organisation_id
  where membership_record.id=a.membership_id and membership_record.organisation_id=a.organisation_id for share of membership_record;
  if not found then raise exception 'Membership billing record is unavailable' using errcode='22023'; end if;
  select p.billing,p.duration_days into product_billing,product_duration_days from public.club_products p
  where p.id=membership_row.product_id and p.organisation_id=membership_row.organisation_id;
  if membership_row.status='active' and (membership_row.ends_at is null or membership_row.ends_at>now()) and a.state='active'
    and product_billing='recurring' and coalesce(product_duration_days,0) not in (1,7)
    and a.frequency in ('weekly','monthly','quarterly','annual')
    and a.next_due_at<=o.next_due_at then
    if a.frequency='monthly' then
      next_due:=public.club_membership_anniversary(a.next_due_at,coalesce(a.billing_anchor_day,extract(day from a.next_due_at at time zone 'UTC')::integer),1);
    else
      next_due:=public.club_next_membership_billing_due(a.next_due_at,a.frequency);
    end if;
    if next_due is not null then
      next_period:=to_char(next_due at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"');
      insert into public.club_membership_billing_obligations(
        organisation_id,arrangement_id,membership_id,user_id,customer_id,provider_type,payment_method_family,
        cash_channel,amount_minor,currency,frequency,next_due_at,period_key,coverage_start_at,coverage_end_at
      ) values(a.organisation_id,a.id,a.membership_id,a.user_id,a.customer_id,a.provider_type,a.payment_method_family,
        a.cash_channel,a.amount_minor,a.currency,a.frequency,next_due,next_period,next_due,
        case when a.frequency='monthly' then public.club_membership_anniversary(next_due,a.billing_anchor_day,1)
          else public.club_next_membership_billing_due(next_due,a.frequency) end)
      on conflict(arrangement_id,period_key) do nothing;
      update public.club_membership_billing_arrangements
      set next_due_at=next_due,last_successful_payment_at=now(),updated_at=now()
      where id=a.id and organisation_id=a.organisation_id;
    end if;
  end if;
  return jsonb_build_object('payment',to_jsonb(pay),
    'obligation',(select to_jsonb(x) from public.club_membership_billing_obligations x where x.id=o.id));
end; $$;
revoke all on function public.club_record_membership_cash_payment(uuid,uuid,uuid,integer,text,text) from public,anon,authenticated;

create or replace function public.club_record_verified_membership_cash_payment(
  p_organisation_id uuid,p_obligation_id uuid,p_location_id uuid,p_amount_minor integer,p_currency text,
  p_idempotency_key text,p_receipt_date date,p_billing_period_start date,p_billing_period_end date,
  p_paid_through_date date,p_verification_note text
) returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare result jsonb; pay public.club_membership_billing_payments%rowtype;
  o public.club_membership_billing_obligations%rowtype;
  a public.club_membership_billing_arrangements%rowtype;
  member_status text; member_ends_at timestamptz; actor_role text;
  note_value text:=nullif(btrim(p_verification_note),'');
  expected_start date; expected_end date; next_boundary timestamptz; first_record boolean;
begin
  if auth.uid() is null or not public.club_capability_allowed(p_organisation_id,auth.uid(),'payments.record_cash') then
    raise exception 'Membership cash payment is not permitted' using errcode='42501';
  end if;
  if p_receipt_date is null or p_receipt_date>current_date or p_billing_period_start is null
    or p_billing_period_end is null or p_billing_period_end<p_billing_period_start
    or p_paid_through_date is null or note_value is null or char_length(note_value)>500 then
    raise exception 'Enter a valid received date, billing period, paid-through date and verification note' using errcode='22023';
  end if;
  select * into o from public.club_membership_billing_obligations
  where id=p_obligation_id and organisation_id=p_organisation_id;
  if not found then raise exception 'Membership billing period was not found' using errcode='P0002'; end if;
  -- Preserve the receipt idempotency contract before validating a replay's
  -- supplied coverage date. Reusing a key with different evidence is a
  -- conflict (23505), while a new key with an incorrect date remains 22023.
  select * into pay from public.club_membership_billing_payments
  where organisation_id=p_organisation_id and provider_event_key=p_idempotency_key for update;
  if found and (pay.obligation_id is distinct from p_obligation_id
    or pay.amount_minor is distinct from p_amount_minor or pay.currency is distinct from p_currency) then
    raise exception 'This cash receipt key is already attached to a different payment' using errcode='23505';
  end if;
  if found and pay.receipt_date is not null and (
    pay.receipt_date is distinct from p_receipt_date
    or pay.billing_period_start is distinct from p_billing_period_start
    or pay.billing_period_end is distinct from p_billing_period_end
    or pay.paid_through_date is distinct from p_paid_through_date
    or pay.verification_note is distinct from note_value
  ) then
    raise exception 'This cash receipt was already recorded with different evidence' using errcode='23505';
  end if;
  select * into a from public.club_membership_billing_arrangements
  where id=o.arrangement_id and organisation_id=o.organisation_id;
  if not found or (a.payment_method_family<>'cash' and a.provider_type<>'cash') or o.frequency<>a.frequency
    or o.frequency not in ('monthly','weekly','quarterly','annual') then
    raise exception 'Cash settlement requires a supported recurring membership period' using errcode='22023';
  end if;
  next_boundary:=coalesce(o.coverage_end_at,case when o.frequency='monthly'
    then public.club_membership_anniversary(o.next_due_at,coalesce(a.billing_anchor_day,extract(day from o.next_due_at at time zone 'UTC')::integer),1)
    else public.club_next_membership_billing_due(o.next_due_at,o.frequency) end);
  expected_start:=(coalesce(o.coverage_start_at,o.next_due_at) at time zone 'UTC')::date;
  if next_boundary is null then raise exception 'The billing period boundary cannot be verified' using errcode='22023'; end if;
  expected_end:=(next_boundary at time zone 'UTC')::date-1;
  if p_billing_period_start<>expected_start or p_billing_period_end<>expected_end then
    raise exception 'The billing period dates do not match this scheduled renewal period' using errcode='22023';
  end if;
  if p_paid_through_date<>expected_end then
    raise exception 'Paid-through date must match the verified obligation coverage period' using errcode='22023';
  end if;
  result:=public.club_record_membership_cash_payment(p_organisation_id,p_obligation_id,p_location_id,p_amount_minor,p_currency,p_idempotency_key);
  select * into pay from public.club_membership_billing_payments
  where organisation_id=p_organisation_id and provider_event_key=p_idempotency_key for update;
  if not found or pay.obligation_id<>p_obligation_id or pay.amount_minor<>p_amount_minor or pay.currency<>p_currency then
    raise exception 'This cash receipt key is already attached to a different payment' using errcode='23505';
  end if;
  if pay.receipt_date is not null and (
    pay.receipt_date is distinct from p_receipt_date or pay.billing_period_start is distinct from p_billing_period_start
    or pay.billing_period_end is distinct from p_billing_period_end or pay.paid_through_date is distinct from p_paid_through_date
    or pay.verification_note is distinct from note_value
  ) then raise exception 'This cash receipt was already recorded with different evidence' using errcode='23505'; end if;
  first_record:=pay.receipt_date is null;
  update public.club_membership_billing_payments set receipt_date=p_receipt_date,
    billing_period_start=p_billing_period_start,billing_period_end=p_billing_period_end,
    paid_through_date=p_paid_through_date,recorded_by=coalesce(recorded_by,auth.uid()),
    verification_note=coalesce(verification_note,note_value)
  where id=pay.id returning * into pay;
  update public.club_membership_payment_access_suspensions set active=false,cleared_at=coalesce(cleared_at,now())
  where organisation_id=p_organisation_id and obligation_id=pay.obligation_id and active;
  select m.status,m.ends_at into member_status,member_ends_at
  from public.club_membership_billing_obligations ob
  join public.club_memberships m on m.id=ob.membership_id and m.organisation_id=ob.organisation_id
  where ob.organisation_id=p_organisation_id and ob.id=pay.obligation_id;
  if first_record then
    select role into actor_role from public.club_members where organisation_id=p_organisation_id and user_id=auth.uid() and active;
    insert into public.club_audit_events(organisation_id,actor_user_id,actor_role,action,target_type,target_id,reason,metadata)
    values(p_organisation_id,auth.uid(),actor_role,'membership.cash_payment_verified','membership_billing_payment',pay.id,note_value,
      jsonb_build_object('obligationId',pay.obligation_id,'amountMinor',pay.amount_minor,'currency',pay.currency,
        'receiptDate',p_receipt_date,'billingPeriodStart',p_billing_period_start,'billingPeriodEnd',p_billing_period_end,
        'paidThroughDate',p_paid_through_date,'locationId',p_location_id,'idempotencyKey',p_idempotency_key));
  end if;
  return jsonb_build_object('payment',to_jsonb(pay),'settlement',result,
    'membershipStatus',member_status,'membershipEndsAt',member_ends_at,
    'coverageNeedsReview',member_status<>'active' or (member_ends_at is not null and member_ends_at<=now()));
end; $$;

-- Backwards-compatible entry point for callers that submit receipt date and
-- paid-through date only. It derives period boundaries from the locked
-- obligation schedule and delegates all settlement, audit and access work to
-- the exact-period implementation above.
create or replace function public.club_record_verified_membership_cash_payment(
  p_organisation_id uuid,p_obligation_id uuid,p_location_id uuid,p_amount_minor integer,p_currency text,
  p_idempotency_key text,p_receipt_date date,p_paid_through_date date,p_verification_note text
) returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare o public.club_membership_billing_obligations%rowtype;
  a public.club_membership_billing_arrangements%rowtype;
  pay public.club_membership_billing_payments%rowtype;
  period_start date; period_end date; next_boundary timestamptz;
begin
  if auth.uid() is null or not public.club_capability_allowed(p_organisation_id,auth.uid(),'payments.record_cash') then
    raise exception 'Membership cash payment is not permitted' using errcode='42501';
  end if;
  select * into pay from public.club_membership_billing_payments
  where organisation_id=p_organisation_id and provider_event_key=p_idempotency_key for update;
  if found and (pay.obligation_id is distinct from p_obligation_id
    or pay.amount_minor is distinct from p_amount_minor or pay.currency is distinct from p_currency) then
    raise exception 'This cash receipt key is already attached to a different payment' using errcode='23505';
  end if;
  if found and pay.receipt_date is not null and (
    pay.receipt_date is distinct from p_receipt_date or pay.paid_through_date is distinct from p_paid_through_date
    or pay.verification_note is distinct from nullif(btrim(p_verification_note),'')
  ) then raise exception 'This cash receipt was already recorded with different evidence' using errcode='23505'; end if;
  select * into o from public.club_membership_billing_obligations
  where id=p_obligation_id and organisation_id=p_organisation_id for share;
  if not found then raise exception 'Membership billing period was not found' using errcode='P0002'; end if;
  select * into a from public.club_membership_billing_arrangements
  where id=o.arrangement_id and organisation_id=o.organisation_id;
  if not found or (a.payment_method_family<>'cash' and a.provider_type<>'cash') or o.frequency<>a.frequency
    or o.frequency not in ('monthly','weekly','quarterly','annual') then
    raise exception 'Cash settlement requires a supported recurring membership period' using errcode='22023';
  end if;
  next_boundary:=coalesce(o.coverage_end_at,case when o.frequency='monthly'
    then public.club_membership_anniversary(o.next_due_at,coalesce(a.billing_anchor_day,extract(day from o.next_due_at at time zone 'UTC')::integer),1)
    else public.club_next_membership_billing_due(o.next_due_at,o.frequency) end);
  period_start:=(coalesce(o.coverage_start_at,o.next_due_at) at time zone 'UTC')::date;
  if next_boundary is null then raise exception 'The billing period boundary cannot be verified' using errcode='22023'; end if;
  period_end:=(next_boundary at time zone 'UTC')::date-1;
  return public.club_record_verified_membership_cash_payment(
    p_organisation_id,p_obligation_id,p_location_id,p_amount_minor,p_currency,p_idempotency_key,
    p_receipt_date,period_start,period_end,p_paid_through_date,p_verification_note);
end; $$;

revoke all on function public.club_record_verified_membership_cash_payment(uuid,uuid,uuid,integer,text,text,date,date,text) from public,anon;
revoke all on function public.club_record_verified_membership_cash_payment(uuid,uuid,uuid,integer,text,text,date,date,date,date,text) from public,anon;
grant execute on function public.club_record_verified_membership_cash_payment(uuid,uuid,uuid,integer,text,text,date,date,text) to authenticated;
grant execute on function public.club_record_verified_membership_cash_payment(uuid,uuid,uuid,integer,text,text,date,date,date,date,text) to authenticated;


do $postflight$
declare cash_def text; verified_def text; legacy_def text;
begin
  cash_def:=pg_get_functiondef('public.club_record_membership_cash_payment(uuid,uuid,uuid,integer,text,text)'::regprocedure);
  verified_def:=pg_get_functiondef('public.club_record_verified_membership_cash_payment(uuid,uuid,uuid,integer,text,text,date,date,date,date,text)'::regprocedure);
  legacy_def:=pg_get_functiondef('public.club_record_verified_membership_cash_payment(uuid,uuid,uuid,integer,text,text,date,date,text)'::regprocedure);
  if position('o.provider_type<>''cash''' in cash_def)=0
     or position('a.provider_type<>''cash''' in verified_def)=0
     or position('period_start' in legacy_def)=0
     or has_function_privilege('anon','public.club_record_membership_cash_payment(uuid,uuid,uuid,integer,text,text)','execute')
     or has_function_privilege('anon','public.club_record_verified_membership_cash_payment(uuid,uuid,uuid,integer,text,text,date,date,text)','execute')
     or has_function_privilege('anon','public.club_record_verified_membership_cash_payment(uuid,uuid,uuid,integer,text,text,date,date,date,date,text)','execute')
     or not has_function_privilege('authenticated','public.club_record_verified_membership_cash_payment(uuid,uuid,uuid,integer,text,text,date,date,text)','execute')
     or not has_function_privilege('authenticated','public.club_record_verified_membership_cash_payment(uuid,uuid,uuid,integer,text,text,date,date,date,date,text)','execute') then
    raise exception 'Cash obligation compatibility postflight failed';
  end if;
  if not exists(select 1 from information_schema.columns where table_schema='public' and table_name='club_membership_billing_payments' and column_name='receipt_date' and data_type='date')
     or not exists(select 1 from information_schema.columns where table_schema='public' and table_name='club_membership_billing_payments' and column_name='billing_period_start' and data_type='date')
     or not exists(select 1 from information_schema.columns where table_schema='public' and table_name='club_membership_billing_payments' and column_name='billing_period_end' and data_type='date')
     or not exists(select 1 from information_schema.columns where table_schema='public' and table_name='club_membership_billing_payments' and column_name='paid_through_date' and data_type='date')
     or not exists(select 1 from information_schema.columns where table_schema='public' and table_name='club_membership_billing_payments' and column_name='recorded_by' and data_type='uuid')
     or not exists(select 1 from information_schema.columns where table_schema='public' and table_name='club_membership_billing_payments' and column_name='verification_note' and data_type='text') then
    raise exception 'Cash payment evidence columns were not installed with the required types';
  end if;
end;
$postflight$;

commit;
