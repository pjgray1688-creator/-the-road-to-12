-- Reconcile paid recurring membership obligations with their contractual
-- coverage end. This is ledger-driven, replay-safe and never creates a charge.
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
     or to_regclass('public.club_entitlement_grants') is null
     or to_regclass('public.club_membership_shared_contracts') is null
     or to_regclass('public.club_stripe_membership_events') is null
     or to_regclass('public.club_membership_join_requests') is null
     or to_regclass('public.club_paypal_pay_in_3_orders') is null
     or to_regclass('public.club_member_import_rows') is null
     or to_regclass('public.club_product_entitlements') is null
     or to_regclass('public.club_audit_events') is null
     or to_regprocedure('public.club_next_membership_billing_due(timestamptz,text)') is null
     or to_regprocedure('public.club_fixed_term_end(timestamptz,integer,text)') is null then
    raise exception 'Membership coverage integrity prerequisites are missing';
  end if;
  if not exists(select 1 from information_schema.columns where table_schema='public' and table_name='club_memberships' and column_name='end_requested_at')
     or not exists(select 1 from information_schema.columns where table_schema='public' and table_name='club_memberships' and column_name='ended_at')
     or not exists(select 1 from information_schema.columns where table_schema='public' and table_name='club_membership_billing_obligations' and column_name='coverage_end_at')
     or not exists(select 1 from information_schema.columns where table_schema='public' and table_name='club_membership_billing_obligations' and column_name='provider_status')
     or not exists(select 1 from information_schema.columns where table_schema='public' and table_name='club_membership_billing_obligations' and column_name='coverage_start_at')
     or not exists(select 1 from information_schema.columns where table_schema='public' and table_name='club_membership_billing_payments' and column_name='provider_event_key')
     or not exists(select 1 from information_schema.columns where table_schema='public' and table_name='club_membership_payment_access_suspensions' and column_name='obligation_id')
     or not exists(select 1 from information_schema.columns where table_schema='public' and table_name='club_membership_payment_access_suspensions' and column_name='active')
     or not exists(select 1 from information_schema.columns where table_schema='public' and table_name='club_membership_shared_contracts' and column_name='paid_through_date')
     or not exists(select 1 from information_schema.columns where table_schema='public' and table_name='club_stripe_membership_events' and column_name='provider_event_key') then
    raise exception 'Membership coverage integrity columns do not match the reviewed schema';
  end if;
end;
$preflight$;

-- Keep the already-applied legacy-expiry correction: explicit, authorised
-- ends_at updates are not replaced with an older import snapshot.
create or replace function public.club_set_fixed_term_membership_boundary()
returns trigger language plpgsql security definer set search_path=pg_catalog,public as $$
declare p public.club_products%rowtype; j public.club_membership_join_requests%rowtype; po public.club_paypal_pay_in_3_orders%rowtype;
  row_data public.club_member_import_rows%rowtype; start_date date; expiry_date date; term_value integer; term_unit text;
begin
  select * into p from public.club_products where id=new.product_id and organisation_id=new.organisation_id;
  if not found or p.is_lifetime then return new; end if;
  -- R12_EXPLICIT_LEGACY_EXPIRY_UPDATE_V1
  if tg_op='UPDATE' and new.source='legacy_import' and new.import_row_id is not null
     and p.legacy_import_category is null and new.ends_at is distinct from old.ends_at then
    if new.ends_at is null then raise exception 'A non-lifetime legacy membership cannot have open-ended validity' using errcode='22023'; end if;
    if new.ends_at<=now() then new.status:='expired'; end if;
    return new;
  end if;
  if new.source='legacy_import' and new.import_row_id is not null then
    select * into row_data from public.club_member_import_rows where id=new.import_row_id and organisation_id=new.organisation_id;
    if found then
      if row_data.normalized_values->>'startDate' ~ '^\d{4}-\d{2}-\d{2}$' then start_date:=(row_data.normalized_values->>'startDate')::date; end if;
      if row_data.normalized_values->>'endDate' ~ '^\d{4}-\d{2}-\d{2}$' then expiry_date:=(row_data.normalized_values->>'endDate')::date; end if;
    end if;
    if start_date is not null then new.starts_at:=start_date::timestamp at time zone 'Europe/London'; end if;
    if expiry_date is not null then new.ends_at:=(expiry_date+1)::timestamp at time zone 'Europe/London';
    elsif new.ends_at is null and p.fixed_term_value is not null then new.ends_at:=public.club_fixed_term_end(new.starts_at,p.fixed_term_value,p.fixed_term_unit); end if;
    if new.ends_at is not null and new.ends_at<=now() then new.status:='expired'; end if;
    return new;
  end if;
  if new.source in ('purchase','member_join') then
    if new.assignment_idempotency_key like 'join:%' then
      select * into j from public.club_membership_join_requests where id=substring(new.assignment_idempotency_key from 6)::uuid and organisation_id=new.organisation_id;
      if found then term_value:=j.fixed_term_value_snapshot; term_unit:=j.fixed_term_unit_snapshot; end if;
    elsif new.assignment_idempotency_key like 'paypal-pay-in-3:%' then
      select * into po from public.club_paypal_pay_in_3_orders where id=substring(new.assignment_idempotency_key from 17)::uuid and organisation_id=new.organisation_id;
      if found then term_value:=po.fixed_term_value_snapshot; term_unit:=po.fixed_term_unit_snapshot; end if;
    end if;
    if term_value is not null then new.ends_at:=public.club_fixed_term_end(new.starts_at,term_value,term_unit); end if;
  elsif new.source='staff_assignment' and new.ends_at is null and p.fixed_term_value is not null then
    new.ends_at:=public.club_fixed_term_end(new.starts_at,p.fixed_term_value,p.fixed_term_unit);
  end if;
  return new;
end;
$$;
revoke all on function public.club_set_fixed_term_membership_boundary() from public,anon,authenticated;

create or replace function public.club_apply_paid_membership_obligation_coverage(p_obligation_id uuid)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare o public.club_membership_billing_obligations%rowtype; a public.club_membership_billing_arrangements%rowtype;
  m public.club_memberships%rowtype; p public.club_products%rowtype; period_end timestamptz;
  paid_minor bigint; changed boolean:=false; paid_through date; new_end timestamptz;
begin
  select * into o from public.club_membership_billing_obligations where id=p_obligation_id for update;
  if not found or o.provider_type is null or o.provider_type not in ('stripe','gocardless') or o.state not in ('paid','recovered') then
    return jsonb_build_object('extended',false,'reason','not_a_successful_membership_payment');
  end if;
  select coalesce(sum(pay.amount_minor),0) into paid_minor
    from public.club_membership_billing_payments pay where pay.obligation_id=o.id and pay.organisation_id=o.organisation_id and pay.currency=o.currency;
  if paid_minor<o.amount_minor then return jsonb_build_object('extended',false,'reason','payment_not_fully_settled'); end if;
  update public.club_membership_payment_access_suspensions set active=false,cleared_at=now()
    where obligation_id=o.id and active and o.provider_status in ('paid','paid_out');
  select * into a from public.club_membership_billing_arrangements
    where id=o.arrangement_id and organisation_id=o.organisation_id for update;
  if not found or a.membership_id<>o.membership_id or a.provider_type<>o.provider_type then
    return jsonb_build_object('extended',false,'reason','arrangement_mismatch');
  end if;
  select * into m from public.club_memberships where id=o.membership_id and organisation_id=o.organisation_id for update;
  if not found or m.status='cancelled' or m.ended_at is not null or m.end_requested_at is not null then
    return jsonb_build_object('extended',false,'reason','membership_ended_or_cancellation_requested');
  end if;
  select * into p from public.club_products where id=m.product_id and organisation_id=m.organisation_id;
  if not found or p.kind<>'membership' or p.is_lifetime or p.billing<>'recurring' then
    return jsonb_build_object('extended',false,'reason','not_a_recurring_non_lifetime_membership');
  end if;
  period_end:=coalesce(o.coverage_end_at,public.club_next_membership_billing_due(o.next_due_at,o.frequency));
  if period_end is null or period_end<=coalesce(o.coverage_start_at,o.next_due_at) then
    return jsonb_build_object('extended',false,'reason','billing_period_unverifiable');
  end if;
  if m.ends_at is not null and m.ends_at>=period_end and m.status<>'expired' then
    return jsonb_build_object('extended',false,'reason','membership_already_covers_period','ends_at',m.ends_at);
  end if;
  update public.club_memberships set ends_at=greatest(coalesce(ends_at,starts_at),period_end),
    status=case when status='expired' then 'active' else status end,updated_at=now()
  where id=m.id and organisation_id=m.organisation_id and status in ('active','expired')
    and ended_at is null and end_requested_at is null
    and (ends_at is null or ends_at<period_end or status='expired')
  returning ends_at into new_end;
  changed:=found;
  if changed then
    paid_through:=((new_end-interval '1 microsecond') at time zone 'Europe/London')::date;
    update public.club_entitlement_grants set ends_at=new_end
      where membership_id=m.id and organisation_id=m.organisation_id and ends_at is distinct from new_end;
    update public.club_membership_shared_contracts set paid_through_date=greatest(coalesce(paid_through_date,paid_through),paid_through),updated_at=now()
      where membership_id=m.id and organisation_id=m.organisation_id;
    insert into public.club_audit_events(organisation_id,action,target_type,target_id,reason,metadata)
      values(m.organisation_id,'membership.coverage_extended_from_settled_payment','membership',m.id,
        'Verified provider payment settled the scheduled membership billing period',
        jsonb_build_object('obligation_id',o.id,'arrangement_id',a.id,'provider',o.provider_type,
          'period_start',o.coverage_start_at,'period_end_exclusive',period_end,'paid_through_date',paid_through,
          'amount_minor',o.amount_minor,'currency',o.currency));
  end if;
  return jsonb_build_object('extended',changed,'membership_id',m.id,'ends_at',coalesce(new_end,m.ends_at));
end;
$$;
revoke all on function public.club_apply_paid_membership_obligation_coverage(uuid) from public,anon,authenticated;

create or replace function public.club_apply_paid_membership_obligation_coverage_trigger()
returns trigger language plpgsql security definer set search_path=pg_catalog,public as $$
declare obligation_id uuid;
begin
  if tg_table_name='club_membership_billing_payments' then
    obligation_id:=(to_jsonb(new)->>'obligation_id')::uuid;
  else
    obligation_id:=(to_jsonb(new)->>'id')::uuid;
  end if;
  perform public.club_apply_paid_membership_obligation_coverage(obligation_id);
  if tg_table_name='club_membership_billing_obligations'
     and new.provider_type='gocardless' and new.provider_status='charged_back' then
    insert into public.club_membership_payment_access_suspensions(organisation_id,membership_id,user_id,obligation_id,reason)
      values(new.organisation_id,new.membership_id,new.user_id,new.id,'payment_reversed')
      on conflict(obligation_id) do update set active=true,cleared_at=null,reason=excluded.reason;
  end if;
  return new;
end;
$$;
revoke all on function public.club_apply_paid_membership_obligation_coverage_trigger() from public,anon,authenticated,service_role;
drop trigger if exists club_apply_paid_membership_obligation_coverage on public.club_membership_billing_obligations;
create trigger club_apply_paid_membership_obligation_coverage
after insert or update of state,coverage_start_at,coverage_end_at,provider_status
on public.club_membership_billing_obligations for each row
execute function public.club_apply_paid_membership_obligation_coverage_trigger();
drop trigger if exists club_apply_paid_membership_payment_coverage on public.club_membership_billing_payments;
create trigger club_apply_paid_membership_payment_coverage
after insert on public.club_membership_billing_payments for each row
execute function public.club_apply_paid_membership_obligation_coverage_trigger();

-- Full recurring-period refunds and disputes are tied back through the exact
-- payment reference. Partial refunds leave the contractual coverage intact.
create or replace function public.club_reconcile_stripe_membership_period_reversal()
returns trigger language plpgsql security definer set search_path=pg_catalog,public as $$
declare o public.club_membership_billing_obligations%rowtype;
begin
  if new.event_type not in ('charge_refunded','dispute_opened','dispute_closed') then return new; end if;
  if new.event_type='dispute_closed' and new.provider_status='won' then
    for o in select distinct obligation.* from public.club_membership_billing_obligations obligation
      join public.club_membership_billing_payments pay on pay.obligation_id=obligation.id and pay.organisation_id=obligation.organisation_id
      where obligation.organisation_id=new.organisation_id and obligation.provider_type='stripe'
        and obligation.membership_id=(select membership_id from public.club_membership_join_requests where id=new.join_request_id)
        and pay.provider_reference in (new.invoice_id,new.charge_id)
        and not exists(select 1 from public.club_stripe_membership_events refunded
          where refunded.join_request_id=new.join_request_id and refunded.event_type='charge_refunded'
            and refunded.invoice_id is not distinct from new.invoice_id and refunded.charge_id is not distinct from new.charge_id)
      for update of obligation loop
      update public.club_membership_billing_obligations set state=case when state='overdue' then 'recovered' else 'paid' end,
        failure_reason=null,provider_status='paid',last_provider_event_at=new.provider_occurred_at,updated_at=now()
        where id=o.id and organisation_id=o.organisation_id;
      update public.club_membership_payment_access_suspensions set active=false,cleared_at=now() where obligation_id=o.id and active;
    end loop;
    return new;
  end if;
  for o in select distinct obligation.* from public.club_membership_billing_obligations obligation
    join public.club_membership_billing_payments pay on pay.obligation_id=obligation.id and pay.organisation_id=obligation.organisation_id
    where obligation.organisation_id=new.organisation_id and obligation.provider_type='stripe'
      and obligation.membership_id=(select membership_id from public.club_membership_join_requests where id=new.join_request_id)
      and pay.provider_reference in (new.invoice_id,new.charge_id)
      and (new.event_type<>'charge_refunded' or new.amount_minor>=pay.amount_minor)
    for update of obligation loop
    update public.club_membership_billing_obligations set state='overdue',
      failure_reason=case when new.event_type='charge_refunded' then 'Stripe membership payment refunded' else 'Stripe membership payment disputed' end,
      provider_status=case when new.event_type='charge_refunded' then 'refunded' else 'disputed' end,
      last_provider_event_at=new.provider_occurred_at,updated_at=now()
      where id=o.id and organisation_id=o.organisation_id;
    insert into public.club_membership_payment_access_suspensions(organisation_id,membership_id,user_id,obligation_id,reason)
      values(o.organisation_id,o.membership_id,o.user_id,o.id,case when new.event_type='charge_refunded' then 'payment_refunded' else 'payment_disputed' end)
      on conflict(obligation_id) do update set active=true,cleared_at=null,reason=excluded.reason;
  end loop;
  return new;
end;
$$;
revoke all on function public.club_reconcile_stripe_membership_period_reversal() from public,anon,authenticated,service_role;
drop trigger if exists club_reconcile_stripe_membership_period_reversal on public.club_stripe_membership_events;
create trigger club_reconcile_stripe_membership_period_reversal
after insert on public.club_stripe_membership_events for each row
execute function public.club_reconcile_stripe_membership_period_reversal();

-- Existing-member Stripe one-off obligation checkouts do not create join
-- request events. Reconcile their refund/dispute reversals by exact ledger
-- reference so reversals cannot silently leave an entitlement active.
create or replace function public.club_record_stripe_membership_obligation_reversal(
  p_provider_event_key text,p_event_type text,p_provider_status text,p_occurred_at timestamptz,
  p_provider_references text[],p_amount_minor integer default null
) returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare o public.club_membership_billing_obligations%rowtype; e public.club_membership_billing_provider_events%rowtype;
  paid_minor bigint; reversal_event text;
begin
  if auth.role()<>'service_role' or nullif(btrim(p_provider_event_key),'') is null or p_occurred_at is null
     or p_event_type not in ('charge_refunded','dispute_opened','dispute_closed')
     or coalesce(cardinality(p_provider_references),0)=0 then
    raise exception 'Stripe membership reversal is invalid' using errcode='42501';
  end if;
  select obligation.* into o
    from public.club_membership_billing_obligations obligation
    join public.club_membership_billing_payments pay on pay.obligation_id=obligation.id and pay.organisation_id=obligation.organisation_id
    where obligation.provider_type='stripe' and pay.provider_reference=any(p_provider_references)
    order by obligation.created_at desc limit 1 for update of obligation;
  if not found then return jsonb_build_object('matched',false); end if;
  insert into public.club_membership_billing_provider_events(organisation_id,provider_type,provider_event_key,event_type,obligation_id,payload,provider_occurred_at,provider_reference)
    values(o.organisation_id,'stripe',p_provider_event_key,'reversal_'||p_event_type,o.id,
      jsonb_build_object('provider_status',p_provider_status,'amount_minor',p_amount_minor,'references',to_jsonb(p_provider_references)),
      p_occurred_at,p_provider_references[1]) on conflict(organisation_id,provider_type,provider_event_key) do nothing returning * into e;
  if not found then return jsonb_build_object('matched',true,'duplicate',true,'obligation_id',o.id); end if;
  select coalesce(sum(pay.amount_minor),0) into paid_minor from public.club_membership_billing_payments pay
    where pay.obligation_id=o.id and pay.organisation_id=o.organisation_id and pay.currency=o.currency
      and pay.provider_reference=any(p_provider_references);
  if p_event_type='charge_refunded' then
    if p_amount_minor is null or p_amount_minor<paid_minor then reversal_event:='payment_refund_partial';
    else reversal_event:='payment_refunded'; end if;
  elsif p_event_type='dispute_closed' and p_provider_status='won' then
    if exists(select 1 from public.club_membership_billing_provider_events prior
      where prior.organisation_id=o.organisation_id and prior.provider_type='stripe' and prior.obligation_id=o.id and prior.event_type='payment_refunded') then
      return jsonb_build_object('matched',true,'duplicate',false,'obligation_id',o.id,'refund_preserved',true);
    end if;
    update public.club_membership_billing_obligations set state=case when o.state='recovered' then 'recovered' else 'paid' end,
      provider_status='paid',failure_reason=null,provider_failure_code=null,updated_at=now() where id=o.id and organisation_id=o.organisation_id;
    update public.club_membership_payment_access_suspensions set active=false,cleared_at=now()
      where obligation_id=o.id and active and reason='payment_disputed';
    return jsonb_build_object('matched',true,'duplicate',false,'obligation_id',o.id,'resolved','dispute_won');
  else
    reversal_event:='payment_disputed';
  end if;
  if reversal_event in ('payment_refunded','payment_disputed') then
    update public.club_membership_billing_obligations set state='overdue',provider_status=case when reversal_event='payment_refunded' then 'refunded' else 'disputed' end,
      failure_reason=case when reversal_event='payment_refunded' then 'Stripe membership payment refunded' else 'Stripe membership payment disputed' end,updated_at=now()
      where id=o.id and organisation_id=o.organisation_id;
    insert into public.club_membership_payment_access_suspensions(organisation_id,membership_id,user_id,obligation_id,reason)
      values(o.organisation_id,o.membership_id,o.user_id,o.id,case when reversal_event='payment_refunded' then 'payment_refunded' else 'payment_disputed' end)
      on conflict(obligation_id) do update set active=true,cleared_at=null,reason=excluded.reason;
  end if;
  return jsonb_build_object('matched',true,'duplicate',false,'obligation_id',o.id,'reversal',reversal_event);
end;
$$;
revoke all on function public.club_record_stripe_membership_obligation_reversal(text,text,text,timestamptz,text[],integer) from public,anon,authenticated;
grant execute on function public.club_record_stripe_membership_obligation_reversal(text,text,text,timestamptz,text[],integer) to service_role;

do $postflight$
declare body text; trigger_count integer;
begin
  select pg_get_functiondef('public.club_set_fixed_term_membership_boundary()'::regprocedure) into body;
  if position('R12_EXPLICIT_LEGACY_EXPIRY_UPDATE_V1' in body)=0
     or position('new.source=''legacy_import''' in lower(body))=0 then
    raise exception 'Corrected legacy expiry behavior was not preserved';
  end if;
  if to_regprocedure('public.club_apply_paid_membership_obligation_coverage(uuid)') is null then
    raise exception 'Paid membership coverage function is missing';
  end if;
  if to_regprocedure('public.club_record_stripe_membership_obligation_reversal(text,text,text,timestamptz,text[],integer)') is null
     or not has_function_privilege('service_role','public.club_record_stripe_membership_obligation_reversal(text,text,text,timestamptz,text[],integer)','execute')
     or has_function_privilege('authenticated','public.club_record_stripe_membership_obligation_reversal(text,text,text,timestamptz,text[],integer)','execute') then
    raise exception 'Stripe obligation reversal RPC security failed';
  end if;
  select count(*) into trigger_count from pg_trigger where tgrelid='public.club_membership_billing_obligations'::regclass
    and tgname='club_apply_paid_membership_obligation_coverage' and not tgisinternal and tgenabled<>'D';
  if trigger_count<>1 then raise exception 'Obligation coverage trigger is missing or duplicated'; end if;
  select count(*) into trigger_count from pg_trigger where tgrelid='public.club_membership_billing_payments'::regclass
    and tgname='club_apply_paid_membership_payment_coverage' and not tgisinternal and tgenabled<>'D';
  if trigger_count<>1 then raise exception 'Payment coverage trigger is missing or duplicated'; end if;
  select count(*) into trigger_count from pg_trigger where tgrelid='public.club_stripe_membership_events'::regclass
    and tgname='club_reconcile_stripe_membership_period_reversal' and not tgisinternal and tgenabled<>'D';
  if trigger_count<>1 then raise exception 'Stripe reversal trigger is missing or duplicated'; end if;
  if has_function_privilege('anon','public.club_apply_paid_membership_obligation_coverage(uuid)','execute')
     or has_function_privilege('authenticated','public.club_apply_paid_membership_obligation_coverage(uuid)','execute')
     or has_function_privilege('service_role','public.club_apply_paid_membership_obligation_coverage(uuid)','execute') then
    raise exception 'Coverage helper must remain trigger-only';
  end if;
end;
$postflight$;
commit;
