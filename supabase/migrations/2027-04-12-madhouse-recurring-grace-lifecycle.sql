-- Madhouse-only recurring arrears/grace enforcement. This never contacts a
-- provider or authorises collection; imported arrangements remain external.
begin;
set local lock_timeout='5s';

do $preflight$
declare definition text;
begin
  if not exists(select 1 from public.club_organisations where slug='madhouse-gym')
    or to_regclass('public.club_membership_billing_obligations') is null
    or to_regclass('public.club_membership_billing_arrangements') is null
    or to_regclass('public.club_membership_billing_payments') is null
    or to_regclass('public.club_membership_payment_access_suspensions') is null
    or to_regclass('public.club_membership_legacy_payment_allocations') is null
    or to_regclass('public.club_membership_legacy_payment_coverage_review') is null
    or to_regprocedure('public.club_membership_grace_expires_at(uuid,text,timestamptz)') is null then
    raise exception 'Madhouse recurring grace lifecycle prerequisites are missing';
  end if;
  select pg_get_functiondef('public.club_refresh_customer_access_projection(uuid,uuid)'::regprocedure) into definition;
  if position('select o.state into grace from public.club_membership_billing_obligations o' in definition)=0
    or position('selected.ends_at<=now() then state:=''expired''' in definition)=0
    or position('selected.starts_at,selected.ends_at,grace' in definition)=0 then
    raise exception 'Member access projection has changed; inspect its deployed definition before applying this migration';
  end if;
end;
$preflight$;

-- Keep existing policy fields; only enable the already agreed seven-day
-- grace and post-grace suspension behavior for Madhouse.
insert into public.club_membership_billing_policies(organisation_id,grace_period_days,suspend_after_days,access_suspension_enabled)
select id,7,7,true from public.club_organisations where slug='madhouse-gym'
on conflict(organisation_id) do update set grace_period_days=7,suspend_after_days=7,access_suspension_enabled=true,updated_at=now();

create or replace function public.club_madhouse_has_verified_previous_period_payment(
  p_organisation_id uuid,p_membership_id uuid,p_arrangement_id uuid,p_due_at timestamptz
) returns boolean language sql stable security definer set search_path=pg_catalog,public as $$
  select exists(
    select 1 from public.club_membership_billing_obligations prior
    where prior.organisation_id=p_organisation_id and prior.membership_id=p_membership_id
      and prior.arrangement_id=p_arrangement_id and prior.state in ('paid','recovered') and prior.last_paid_at is not null
      and prior.next_due_at<p_due_at and prior.coverage_end_at between p_due_at-interval '1 day' and p_due_at+interval '1 day'
      and exists(select 1 from public.club_membership_billing_payments payment
        where payment.organisation_id=p_organisation_id and payment.obligation_id=prior.id
          and payment.amount_minor=prior.amount_minor and payment.currency=prior.currency)
  ) or exists(
    select 1 from public.club_membership_legacy_payment_allocations allocation
    join public.club_provider_financial_transactions transaction on transaction.id=allocation.provider_transaction_id
      and transaction.organisation_id=allocation.organisation_id
    where allocation.organisation_id=p_organisation_id and allocation.membership_id=p_membership_id
      and allocation.reversed_at is null and allocation.coverage_end_at between p_due_at-interval '1 day' and p_due_at+interval '1 day'
      and transaction.event_kind='payment' and not coalesce(transaction.r12_duplicate,false)
      and ((transaction.provider_type='stripe' and transaction.provider_status='succeeded')
        or (transaction.provider_type='gocardless' and transaction.provider_status='paid_out'))
  );
$$;
alter function public.club_madhouse_has_verified_previous_period_payment(uuid,uuid,uuid,timestamptz) owner to postgres;
revoke all on function public.club_madhouse_has_verified_previous_period_payment(uuid,uuid,uuid,timestamptz) from public,anon,authenticated;
grant execute on function public.club_madhouse_has_verified_previous_period_payment(uuid,uuid,uuid,timestamptz) to service_role;

create or replace function public.club_evaluate_madhouse_recurring_grace(p_as_of timestamptz default now())
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare org_id uuid; a public.club_membership_billing_arrangements%rowtype; o public.club_membership_billing_obligations%rowtype;
  base_expiry timestamptz; extension_expiry timestamptz; source_reference text; payment_time timestamptz;
  prior_paid boolean; review_pending boolean; made integer:=0; entered_grace integer:=0; suspended integer:=0; recovered integer:=0;
begin
  if auth.role() is distinct from 'service_role' then raise exception 'Madhouse grace worker is service-only' using errcode='42501'; end if;
  select id into strict org_id from public.club_organisations where slug='madhouse-gym';

  -- External imported schedules may not yet have their due obligation after a
  -- missed cycle. Create ledger rows only; collection_control remains external.
  insert into public.club_membership_billing_obligations(
    organisation_id,arrangement_id,membership_id,user_id,customer_id,provider_type,payment_method_family,
    provider_customer_reference,provider_subscription_reference,amount_minor,currency,frequency,next_due_at,period_key,state)
  select a.organisation_id,a.id,a.membership_id,a.user_id,a.customer_id,a.provider_type,a.payment_method_family,
    a.provider_customer_reference,a.provider_subscription_reference,a.amount_minor,a.currency,a.frequency,a.next_due_at,
    'madhouse-external:'||to_char(a.next_due_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    case when a.next_due_at<=p_as_of then 'due' else 'upcoming' end
  from public.club_membership_billing_arrangements a
  join public.club_memberships m on m.id=a.membership_id and m.organisation_id=a.organisation_id
  join public.club_products p on p.id=m.product_id and p.organisation_id=m.organisation_id
  where a.organisation_id=org_id and a.state='active' and a.collection_control='external'
    and a.collection_status='blocked' and a.frequency='monthly' and p.billing='recurring'
    and coalesce(p.duration_days,0) not in (1,7)
    and not exists(select 1 from public.club_membership_billing_obligations existing
      where existing.arrangement_id=a.id and existing.organisation_id=a.organisation_id and existing.next_due_at=a.next_due_at)
  on conflict(arrangement_id,period_key) do nothing;
  get diagnostics made=row_count;

  -- Link already verified legacy allocations into their corresponding R12
  -- obligation once. This is ledger reconciliation only, not a provider action.
  for o in select obligation.* from public.club_membership_billing_obligations obligation
    join public.club_membership_billing_arrangements arrangement on arrangement.id=obligation.arrangement_id and arrangement.organisation_id=obligation.organisation_id
    join public.club_memberships membership on membership.id=obligation.membership_id and membership.organisation_id=obligation.organisation_id
    join public.club_products product on product.id=membership.product_id and product.organisation_id=membership.organisation_id
    where obligation.organisation_id=org_id and arrangement.state='active' and obligation.frequency='monthly'
      and obligation.state not in ('paid','recovered','cancelled','waived')
      and product.billing='recurring' and coalesce(product.duration_days,0) not in (1,7)
      and exists(select 1 from public.club_membership_legacy_payment_allocations allocation
        join public.club_provider_financial_transactions transaction on transaction.id=allocation.provider_transaction_id and transaction.organisation_id=allocation.organisation_id
        where allocation.organisation_id=obligation.organisation_id and allocation.membership_id=obligation.membership_id and allocation.reversed_at is null
          and allocation.coverage_start_at<=obligation.next_due_at+interval '1 day' and allocation.coverage_end_at>obligation.next_due_at
          and allocation.amount_minor=obligation.amount_minor and allocation.currency=obligation.currency and transaction.event_kind='payment'
          and not coalesce(transaction.r12_duplicate,false)
          and ((transaction.provider_type='stripe' and transaction.provider_status='succeeded') or (transaction.provider_type='gocardless' and transaction.provider_status='paid_out')))
    order by obligation.next_due_at,obligation.id for update of obligation loop
    select transaction.provider_transaction_reference,coalesce(transaction.provider_status_updated_at,o.created_at)
      into source_reference,payment_time
    from public.club_provider_financial_transactions transaction
    join public.club_membership_legacy_payment_allocations allocation on allocation.provider_transaction_id=transaction.id
      and allocation.organisation_id=transaction.organisation_id and allocation.membership_id=o.membership_id
      and allocation.reversed_at is null and allocation.coverage_start_at<=o.next_due_at+interval '1 day'
      and allocation.coverage_end_at>o.next_due_at and allocation.amount_minor=o.amount_minor and allocation.currency=o.currency
    where transaction.organisation_id=org_id and transaction.event_kind='payment' and not coalesce(transaction.r12_duplicate,false)
      and ((transaction.provider_type='stripe' and transaction.provider_status='succeeded')
        or (transaction.provider_type='gocardless' and transaction.provider_status='paid_out'))
    order by allocation.allocated_at desc limit 1;
    insert into public.club_membership_billing_payments(organisation_id,obligation_id,amount_minor,currency,provider_reference,provider_event_key,occurred_at)
    values(org_id,o.id,o.amount_minor,o.currency,source_reference,'legacy-allocation:'||o.id::text,payment_time)
    on conflict do nothing;
    update public.club_membership_billing_obligations set state=case when state in ('failed','grace','retry_scheduled','overdue') then 'recovered' else 'paid' end,
      last_paid_at=coalesce(last_paid_at,payment_time),last_payment_reference=coalesce(last_payment_reference,source_reference),failure_reason=null,
      grace_started_at=null,recovery_exhausted_at=null,updated_at=now() where id=o.id and organisation_id=org_id;
  end loop;

  for o in select obligation.* from public.club_membership_billing_obligations obligation
    join public.club_membership_billing_arrangements arrangement on arrangement.id=obligation.arrangement_id and arrangement.organisation_id=obligation.organisation_id
    join public.club_memberships membership on membership.id=obligation.membership_id and membership.organisation_id=obligation.organisation_id
    join public.club_products product on product.id=membership.product_id and product.organisation_id=membership.organisation_id
    where obligation.organisation_id=org_id and arrangement.state='active' and obligation.frequency='monthly'
      and obligation.payment_method_family in ('recurring_card','direct_debit')
      and product.billing='recurring' and coalesce(product.duration_days,0) not in (1,7)
      and obligation.next_due_at<=p_as_of and obligation.state not in ('paid','recovered','cancelled','waived')
      and not exists(select 1 from public.club_membership_shared_contracts contract
        where contract.organisation_id=obligation.organisation_id and contract.membership_id=obligation.membership_id
          and contract.imported and contract.provider_reconciliation_state='pending')
    order by obligation.next_due_at,obligation.id for update of obligation loop
    select * into a from public.club_membership_billing_arrangements where id=o.arrangement_id and organisation_id=org_id;
    prior_paid:=public.club_madhouse_has_verified_previous_period_payment(org_id,o.membership_id,o.arrangement_id,o.next_due_at);
    select exists(select 1 from public.club_membership_legacy_payment_coverage_review review
      where review.organisation_id=org_id and review.review_state='open'
        and o.membership_id=any(review.candidate_membership_ids)) into review_pending;

    if o.state='upcoming' then
      update public.club_membership_billing_obligations set state='due',updated_at=now() where id=o.id;
    end if;
    if review_pending and not prior_paid then
      -- Existing verified-provider evidence has one or more candidate
      -- memberships awaiting staff resolution. Keep the obligation visible as
      -- due, but do not assert non-payment or suspend access from ambiguity.
      update public.club_membership_billing_obligations set state='due',
        failure_reason='Provider payment evidence is awaiting membership review',updated_at=now()
        where id=o.id and organisation_id=org_id and state not in ('paid','recovered');
    elsif prior_paid then
      base_expiry:=public.club_membership_grace_expires_at(org_id,o.payment_method_family,o.next_due_at);
      select max(extension.new_grace_expires_at) into extension_expiry
      from public.club_membership_payment_grace_extensions extension
      left join public.club_membership_payment_grace_extension_closures closure on closure.extension_id=extension.id
      where extension.organisation_id=org_id and extension.obligation_id=o.id and closure.extension_id is null;
      if p_as_of<greatest(base_expiry,coalesce(extension_expiry,base_expiry)) then
        update public.club_membership_billing_obligations set state='grace',grace_started_at=least(coalesce(grace_started_at,next_due_at),next_due_at),
          grace_expires_at=base_expiry,updated_at=now() where id=o.id and state<>'grace';
        update public.club_membership_billing_obligations set grace_expires_at=base_expiry,grace_started_at=least(coalesce(grace_started_at,next_due_at),next_due_at),updated_at=now()
          where id=o.id and state='grace' and grace_expires_at is distinct from base_expiry;
        entered_grace:=entered_grace+1;
        update public.club_membership_payment_access_suspensions set active=false,cleared_at=p_as_of where organisation_id=org_id and obligation_id=o.id and active;
      else
        update public.club_membership_billing_obligations set state='overdue',recovery_exhausted_at=coalesce(recovery_exhausted_at,p_as_of),updated_at=now()
          where id=o.id and state<>'overdue';
        insert into public.club_membership_payment_access_suspensions(organisation_id,membership_id,user_id,obligation_id)
        values(org_id,o.membership_id,o.user_id,o.id) on conflict(obligation_id) do update set active=true,cleared_at=null;
        suspended:=suspended+1;
      end if;
    else
      update public.club_membership_billing_obligations set state='overdue',failure_reason=coalesce(failure_reason,'No verified payment covers the previous billing period'),
        recovery_exhausted_at=coalesce(recovery_exhausted_at,p_as_of),updated_at=now() where id=o.id and state<>'overdue';
      insert into public.club_membership_payment_access_suspensions(organisation_id,membership_id,user_id,obligation_id)
      values(org_id,o.membership_id,o.user_id,o.id) on conflict(obligation_id) do update set active=true,cleared_at=null;
      suspended:=suspended+1;
    end if;
  end loop;

  -- A settled obligation always clears its matching suspension. Existing payment
  -- webhooks do this too; this makes the scheduled path idempotent after retries.
  update public.club_membership_payment_access_suspensions suspension set active=false,cleared_at=p_as_of
  from public.club_membership_billing_obligations obligation
  where suspension.organisation_id=org_id and suspension.obligation_id=obligation.id
    and obligation.organisation_id=org_id and obligation.state in ('paid','recovered') and suspension.active;
  get diagnostics recovered=row_count;
  return jsonb_build_object('organisation_id',org_id,'evaluated_at',p_as_of,'obligations_materialized',made,
    'grace_active_or_refreshed',entered_grace,'suspended',suspended,'suspensions_cleared',recovered);
end $$;
alter function public.club_evaluate_madhouse_recurring_grace(timestamptz) owner to postgres;
revoke all on function public.club_evaluate_madhouse_recurring_grace(timestamptz) from public,anon,authenticated;
grant execute on function public.club_evaluate_madhouse_recurring_grace(timestamptz) to service_role;

-- Add an effective grace end to access projection without changing the stored
-- paid-through date. Only monthly recurring obligations with prior paid proof
-- may authorize access beyond membership.ends_at.
do $projection_patch$
declare definition text; original text; replacement text;
begin
  select pg_get_functiondef('public.club_refresh_customer_access_projection(uuid,uuid)'::regprocedure) into definition;
  original:='declare c public.club_customers%rowtype; selected record; suspended boolean:=false; grace text; state text:=''no_access''; why text:=''no_membership''; allowed boolean:=false; result public.club_member_access_projection%rowtype;';
  replacement:='declare c public.club_customers%rowtype; selected record; suspended boolean:=false; grace text; grace_until timestamptz; grace_eligible boolean:=false; state text:=''no_access''; why text:=''no_membership''; allowed boolean:=false; result public.club_member_access_projection%rowtype;';
  if position(replacement in definition)=0 then
    if position(original in definition)=0 then raise exception 'Projection declaration changed; refusing unsafe access patch'; end if;
    definition:=replace(definition,original,replacement);
  end if;
  original:='select o.state into grace from public.club_membership_billing_obligations o where o.organisation_id=p_organisation_id and o.membership_id=selected.id order by o.next_due_at desc limit 1;';
  replacement:=$q$select o.state,greatest(o.grace_expires_at,coalesce((select max(extension.new_grace_expires_at) from public.club_membership_payment_grace_extensions extension
      left join public.club_membership_payment_grace_extension_closures closure on closure.extension_id=extension.id
      where extension.organisation_id=o.organisation_id and extension.obligation_id=o.id and closure.extension_id is null),o.grace_expires_at)) into grace,grace_until
    from public.club_membership_billing_obligations o where o.organisation_id=p_organisation_id and o.membership_id=selected.id order by o.next_due_at desc limit 1;
  select exists(select 1 from public.club_membership_billing_obligations current
    join public.club_membership_billing_arrangements arrangement on arrangement.id=current.arrangement_id and arrangement.organisation_id=current.organisation_id
    join public.club_memberships membership on membership.id=current.membership_id and membership.organisation_id=current.organisation_id
    join public.club_products product on product.id=membership.product_id and product.organisation_id=membership.organisation_id
    where current.organisation_id=p_organisation_id and current.membership_id=selected.id and current.state='grace'
      and greatest(current.grace_expires_at,coalesce((select max(extension.new_grace_expires_at) from public.club_membership_payment_grace_extensions extension
        left join public.club_membership_payment_grace_extension_closures closure on closure.extension_id=extension.id
        where extension.organisation_id=current.organisation_id and extension.obligation_id=current.id and closure.extension_id is null),current.grace_expires_at))>now()
      and current.frequency='monthly' and current.payment_method_family in ('recurring_card','direct_debit')
      and product.billing='recurring' and coalesce(product.duration_days,0) not in (1,7)
      and not exists(select 1 from public.club_membership_shared_contracts contract where contract.organisation_id=current.organisation_id
        and contract.membership_id=current.membership_id and contract.imported and contract.provider_reconciliation_state='pending')
      and public.club_madhouse_has_verified_previous_period_payment(p_organisation_id,current.membership_id,current.arrangement_id,current.next_due_at)) into grace_eligible;$q$;
  if position(replacement in definition)=0 then
    if position(original in definition)=0 then raise exception 'Projection grace lookup changed; refusing unsafe access patch'; end if;
    definition:=replace(definition,original,replacement);
  end if;
  original:='elsif selected.ends_at is not null and selected.ends_at<=now() then state:=''expired''; why:=''membership_expired'';';
  replacement:='elsif selected.ends_at is not null and selected.ends_at<=now() and not grace_eligible then state:=''expired''; why:=''membership_expired'';';
  if position(replacement in definition)=0 then
    if position(original in definition)=0 then raise exception 'Projection expiry branch changed; refusing unsafe access patch'; end if;
    definition:=replace(definition,original,replacement);
  end if;
  original:='values(p_organisation_id,p_customer_id,selected.id,allowed,state,why,selected.starts_at,selected.ends_at,grace,selected.scope,coalesce(selected.location_ids,''{}''),selected.source,now())';
  replacement:='values(p_organisation_id,p_customer_id,selected.id,allowed,state,why,selected.starts_at,case when grace_eligible and selected.ends_at is not null then greatest(selected.ends_at,grace_until) else selected.ends_at end,grace,selected.scope,coalesce(selected.location_ids,''{}''),selected.source,now())';
  if position(replacement in definition)=0 then
    if position(original in definition)=0 then raise exception 'Projection validity write changed; refusing unsafe access patch'; end if;
    definition:=replace(definition,original,replacement);
  end if;
  execute definition;
end;
$projection_patch$;

do $postflight$
declare definition text; org_id uuid;
begin
  select id into strict org_id from public.club_organisations where slug='madhouse-gym';
  select pg_get_functiondef('public.club_refresh_customer_access_projection(uuid,uuid)'::regprocedure) into definition;
  if position('grace_eligible' in definition)=0 or position('club_membership_legacy_payment_allocations' in definition)=0 then
    raise exception 'Grace access proof was not installed';
  end if;
  if has_function_privilege('anon','public.club_evaluate_madhouse_recurring_grace(timestamptz)','execute') then
    raise exception 'Service-only grace evaluator is exposed publicly';
  end if;
  if public.club_membership_grace_expires_at(org_id,'recurring_card',timestamptz '2026-12-27 12:00:00+00')
    is distinct from timestamptz '2027-01-03 12:00:00+00' then raise exception 'Madhouse grace duration is not seven calendar days'; end if;
end;
$postflight$;
commit;
