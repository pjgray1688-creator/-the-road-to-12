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
      and not coalesce(transaction.r12_duplicate,false)
      and ((transaction.provider_type='stripe' and transaction.event_kind='payment' and transaction.provider_status='succeeded')
        or (transaction.provider_type='gocardless' and transaction.provider_status='paid_out'
          and transaction.provider_transaction_reference like 'PM%' and transaction.amount_minor>0))
  );
$$;
alter function public.club_madhouse_has_verified_previous_period_payment(uuid,uuid,uuid,timestamptz) owner to postgres;
revoke all on function public.club_madhouse_has_verified_previous_period_payment(uuid,uuid,uuid,timestamptz) from public,anon,authenticated;
grant execute on function public.club_madhouse_has_verified_previous_period_payment(uuid,uuid,uuid,timestamptz) to service_role;

-- Legacy billing has no arrangement or imported schedule. Its only safe due
-- anchor is the exclusive end of a verified provider allocation. A current
-- provider retry/failure is corroboration; provider event timestamps never
-- create a contractual date. Only a unique, account-scoped identity and
-- holder match can be returned to the evaluator.
create or replace function public.club_madhouse_legacy_due_evidence(p_as_of timestamptz default now())
returns table(membership_id uuid,customer_id uuid,provider_type text,provider_account_key text,
  provider_customer_reference text,amount_minor integer,currency text,due_at timestamptz,
  payment_method_family text,provider_transaction_reference text,provider_status text,
  provider_charge_date date,evidence_count integer,provider_count integer,candidate_count integer)
language sql stable security definer set search_path=pg_catalog,public as $$
  with latest as (
    select distinct on (allocation.organisation_id,allocation.membership_id)
      allocation.organisation_id,allocation.membership_id,allocation.customer_id,
      allocation.coverage_start_at,allocation.coverage_end_at,allocation.amount_minor,
      allocation.currency,allocation.provider_transaction_id
    from public.club_membership_legacy_payment_allocations allocation
    join public.club_provider_financial_transactions paid on paid.id=allocation.provider_transaction_id
      and paid.organisation_id=allocation.organisation_id
    where allocation.organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid
      and allocation.reversed_at is null and not coalesce(paid.r12_duplicate,false)
      and ((paid.provider_type='stripe' and paid.event_kind='payment' and paid.provider_status='succeeded')
        or (paid.provider_type='gocardless' and paid.provider_status='paid_out'
          and paid.provider_transaction_reference like 'PM%' and paid.amount_minor>0))
    order by allocation.organisation_id,allocation.membership_id,allocation.coverage_end_at desc,allocation.allocated_at desc
  ), eligible as (
    select latest.*,membership.product_id
    from latest
    join public.club_memberships membership on membership.id=latest.membership_id
      and membership.organisation_id=latest.organisation_id and membership.status='active'
      and membership.ended_at is null and membership.end_requested_at is null
    join public.club_products product on product.id=membership.product_id
      and product.organisation_id=membership.organisation_id
    where product.kind='membership' and product.billing='recurring' and not product.is_lifetime
      and coalesce(product.duration_days,0) not in (1,7)
      and latest.coverage_end_at<=p_as_of
      and latest.coverage_end_at-latest.coverage_start_at between interval '25 days' and interval '35 days'
      and (exists(select 1 from public.club_membership_holders holder
        where holder.organisation_id=latest.organisation_id and holder.membership_id=latest.membership_id
          and (holder.customer_id=latest.customer_id or exists(select 1 from public.club_customers holder_customer
            where holder_customer.id=latest.customer_id and holder_customer.organisation_id=latest.organisation_id
              and holder_customer.user_id is not null and holder.user_id=holder_customer.user_id)))
        or exists(select 1 from public.club_membership_shared_contracts household
          where household.organisation_id=latest.organisation_id and household.membership_id=latest.membership_id
            and household.responsible_payer_customer_id=latest.customer_id))
  ), matches as (
    select distinct eligible.membership_id,eligible.customer_id,eligible.amount_minor,eligible.currency,
      eligible.coverage_end_at as due_at,transaction.id as transaction_id,transaction.provider_type,
      transaction.provider_account_key,transaction.provider_customer_reference,transaction.provider_transaction_reference,
      transaction.provider_status,transaction.charge_date,transaction.provider_status_updated_at,
      case when transaction.provider_type='stripe' then 'recurring_card' else 'direct_debit' end as payment_method_family
    from eligible
    left join public.club_membership_holders holder on holder.organisation_id=eligible.organisation_id
      and holder.membership_id=eligible.membership_id
    join public.club_customers customer on customer.id=eligible.customer_id and customer.organisation_id=eligible.organisation_id
    join public.club_provider_customer_identity_links link on link.organisation_id=eligible.organisation_id
      and link.customer_id=eligible.customer_id and link.provider_type in ('stripe','gocardless')
      and link.verified_by is not null and link.verified_at is not null
    join public.club_provider_financial_transactions transaction on transaction.organisation_id=eligible.organisation_id
      and transaction.provider_type=link.provider_type and transaction.provider_account_key=link.provider_account_key
      and transaction.provider_customer_reference=link.provider_customer_reference
      and (transaction.customer_id is null or transaction.customer_id=link.customer_id)
      and (transaction.membership_id is null or transaction.membership_id=eligible.membership_id)
      and transaction.amount_minor=eligible.amount_minor and transaction.currency=eligible.currency
      and not coalesce(transaction.r12_duplicate,false)
      and ((transaction.provider_type='stripe' and transaction.event_kind in ('payment','failed_attempt') and transaction.provider_status in
            ('processing','requires_action','requires_payment_method','requires_confirmation','failed','payment_failed'))
        or (transaction.provider_type='gocardless' and transaction.provider_transaction_reference like 'PM%'
          and transaction.amount_minor>0 and transaction.provider_status in
            ('created','pending_customer_approval','pending_submission','submitted','confirmed','failed','resubmission_requested','retry_scheduled')))
      and greatest(coalesce(transaction.charge_date::timestamp at time zone 'Europe/London','-infinity'::timestamptz),
          coalesce(transaction.provider_status_updated_at,transaction.provider_created_at,transaction.imported_at,'-infinity'::timestamptz))
          >= eligible.coverage_end_at-interval '7 days'
      and not exists(select 1 from public.club_membership_legacy_payment_allocations already
        where already.organisation_id=transaction.organisation_id and already.provider_transaction_id=transaction.id
          and already.reversed_at is null)
    where exists(select 1 from public.club_membership_shared_contracts household
        where household.organisation_id=eligible.organisation_id and household.membership_id=eligible.membership_id
          and household.responsible_payer_customer_id=eligible.customer_id)
      or holder.customer_id=eligible.customer_id
      or (customer.user_id is not null and holder.user_id=customer.user_id)
  ), tx_counts as (
    select transaction_id,count(distinct membership_id)::integer as transaction_membership_count
    from matches group by transaction_id
  ), unique_membership_per_transaction as (
    select matches.*,tx_counts.transaction_membership_count from matches
      join tx_counts using(transaction_id)
  ), by_membership as (
    select membership_id,customer_id,
      (array_agg(provider_type order by provider_status_updated_at desc nulls last,provider_transaction_reference))[1] as provider_type,
      (array_agg(provider_account_key order by provider_status_updated_at desc nulls last,provider_transaction_reference))[1] as provider_account_key,
      (array_agg(provider_customer_reference order by provider_status_updated_at desc nulls last,provider_transaction_reference))[1] as provider_customer_reference,
      amount_minor,currency,due_at,
      (array_agg(payment_method_family order by provider_status_updated_at desc nulls last,provider_transaction_reference))[1] as payment_method_family,
      (array_agg(provider_transaction_reference order by provider_status_updated_at desc nulls last,provider_transaction_reference))[1] as provider_transaction_reference,
      (array_agg(provider_status order by provider_status_updated_at desc nulls last,provider_transaction_reference))[1] as provider_status,
      (array_agg(charge_date order by provider_status_updated_at desc nulls last,provider_transaction_reference))[1] as provider_charge_date,
      count(distinct transaction_id)::integer as evidence_count,
      count(distinct provider_type||':'||provider_account_key)::integer as provider_count,
      max(transaction_membership_count)::integer as candidate_count
    from unique_membership_per_transaction
    group by membership_id,customer_id,amount_minor,currency,due_at
  )
  select * from by_membership
$$;
alter function public.club_madhouse_legacy_due_evidence(timestamptz) owner to postgres;
revoke all on function public.club_madhouse_legacy_due_evidence(timestamptz) from public,anon,authenticated;
grant execute on function public.club_madhouse_legacy_due_evidence(timestamptz) to service_role;

create or replace function public.club_evaluate_madhouse_recurring_grace(p_as_of timestamptz default now())
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare org_id uuid; o public.club_membership_billing_obligations%rowtype; refresh_customer_id uuid;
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
    and a.collection_status='blocked' and a.frequency='monthly' and p.kind='membership' and p.billing='recurring' and not p.is_lifetime
    and coalesce(p.duration_days,0) not in (1,7)
    and not exists(select 1 from public.club_membership_billing_obligations existing
      where existing.arrangement_id=a.id and existing.organisation_id=a.organisation_id and existing.next_due_at=a.next_due_at)
  on conflict(arrangement_id,period_key) do nothing;
  get diagnostics made=row_count;

  -- Materialize a legacy obligation only when a verified paid coverage edge,
  -- current account-scoped payment evidence and a unique holder identity agree.
  -- No obligation or access denial is inferred from the imported active status
  -- or the absence of an R12 arrangement.
  perform pg_advisory_xact_lock(hashtextextended('madhouse-legacy-arrears:'||org_id::text,0));
  insert into public.club_membership_billing_obligations(
    organisation_id,arrangement_id,membership_id,user_id,customer_id,provider_type,payment_method_family,
    provider_customer_reference,provider_subscription_reference,amount_minor,currency,frequency,next_due_at,period_key,state,
    provider_payment_reference,provider_status,provider_charge_date,provider_created_at)
  select org_id,null,evidence.membership_id,coalesce(customer.user_id,holder.user_id),evidence.customer_id,
    evidence.provider_type,evidence.payment_method_family,evidence.provider_customer_reference,null,
    evidence.amount_minor,evidence.currency,'monthly',evidence.due_at,
    'madhouse-legacy:'||evidence.membership_id::text||':'||to_char(evidence.due_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    case when evidence.provider_status in ('created','pending_customer_approval','pending_submission','submitted','confirmed','resubmission_requested','retry_scheduled','processing','requires_action','requires_confirmation')
      then 'payment_pending' else 'failed' end,
    evidence.provider_transaction_reference,evidence.provider_status,evidence.provider_charge_date,
    transaction.provider_created_at
  from public.club_madhouse_legacy_due_evidence(p_as_of) evidence
  join public.club_provider_financial_transactions transaction on transaction.organisation_id=org_id
    and transaction.provider_type=evidence.provider_type and transaction.provider_account_key=evidence.provider_account_key
    and transaction.provider_transaction_reference=evidence.provider_transaction_reference
  join public.club_customers customer on customer.id=evidence.customer_id and customer.organisation_id=org_id
  left join lateral (select holder.user_id from public.club_membership_holders holder
    where holder.organisation_id=org_id and holder.membership_id=evidence.membership_id
      and (holder.customer_id=evidence.customer_id or (customer.user_id is not null and holder.user_id=customer.user_id))
    order by (holder.customer_id=evidence.customer_id) desc limit 1) holder on true
  where evidence.provider_count=1 and evidence.candidate_count=1
    and not exists(select 1 from public.club_membership_billing_obligations existing
      where existing.organisation_id=org_id and existing.membership_id=evidence.membership_id
        and existing.next_due_at=evidence.due_at and existing.arrangement_id is null)
  on conflict do nothing;
  get diagnostics made=row_count;

  -- Link already verified legacy allocations into their corresponding R12
  -- obligation once. This is ledger reconciliation only, not a provider action.
  for o in select obligation.* from public.club_membership_billing_obligations obligation
    left join public.club_membership_billing_arrangements arrangement on arrangement.id=obligation.arrangement_id and arrangement.organisation_id=obligation.organisation_id
    join public.club_memberships membership on membership.id=obligation.membership_id and membership.organisation_id=obligation.organisation_id
    join public.club_products product on product.id=membership.product_id and product.organisation_id=membership.organisation_id
    where obligation.organisation_id=org_id and (arrangement.state='active' or obligation.arrangement_id is null) and obligation.frequency='monthly'
      and obligation.state not in ('paid','recovered','cancelled','waived')
      and product.kind='membership' and product.billing='recurring' and not product.is_lifetime and coalesce(product.duration_days,0) not in (1,7)
      and exists(select 1 from public.club_membership_legacy_payment_allocations allocation
        join public.club_provider_financial_transactions transaction on transaction.id=allocation.provider_transaction_id and transaction.organisation_id=allocation.organisation_id
        where allocation.organisation_id=obligation.organisation_id and allocation.membership_id=obligation.membership_id and allocation.reversed_at is null
          and allocation.coverage_start_at<=obligation.next_due_at+interval '1 day' and allocation.coverage_end_at>obligation.next_due_at
          and allocation.amount_minor=obligation.amount_minor and allocation.currency=obligation.currency
          and not coalesce(transaction.r12_duplicate,false)
          and ((transaction.provider_type='stripe' and transaction.event_kind='payment' and transaction.provider_status='succeeded')
            or (transaction.provider_type='gocardless' and transaction.provider_status='paid_out'
              and transaction.provider_transaction_reference like 'PM%' and transaction.amount_minor>0)))
    order by obligation.next_due_at,obligation.id for update of obligation loop
    select transaction.provider_transaction_reference,coalesce(transaction.provider_status_updated_at,o.created_at)
      into source_reference,payment_time
    from public.club_provider_financial_transactions transaction
    join public.club_membership_legacy_payment_allocations allocation on allocation.provider_transaction_id=transaction.id
      and allocation.organisation_id=transaction.organisation_id and allocation.membership_id=o.membership_id
      and allocation.reversed_at is null and allocation.coverage_start_at<=o.next_due_at+interval '1 day'
      and allocation.coverage_end_at>o.next_due_at and allocation.amount_minor=o.amount_minor and allocation.currency=o.currency
    where transaction.organisation_id=org_id and not coalesce(transaction.r12_duplicate,false)
      and ((transaction.provider_type='stripe' and transaction.event_kind='payment' and transaction.provider_status='succeeded')
        or (transaction.provider_type='gocardless' and transaction.provider_status='paid_out'
          and transaction.provider_transaction_reference like 'PM%' and transaction.amount_minor>0))
    order by allocation.allocated_at desc limit 1;
    insert into public.club_membership_billing_payments(organisation_id,obligation_id,amount_minor,currency,provider_reference,provider_event_key,occurred_at)
    values(org_id,o.id,o.amount_minor,o.currency,source_reference,'legacy-allocation:'||o.id::text,payment_time)
    on conflict do nothing;
    update public.club_membership_billing_obligations set state=case when state in ('failed','grace','retry_scheduled','overdue') then 'recovered' else 'paid' end,
      last_paid_at=coalesce(last_paid_at,payment_time),last_payment_reference=coalesce(last_payment_reference,source_reference),failure_reason=null,
      grace_started_at=null,recovery_exhausted_at=null,updated_at=now() where id=o.id and organisation_id=org_id;
  end loop;

  for o in select obligation.* from public.club_membership_billing_obligations obligation
    left join public.club_membership_billing_arrangements arrangement on arrangement.id=obligation.arrangement_id and arrangement.organisation_id=obligation.organisation_id
    join public.club_memberships membership on membership.id=obligation.membership_id and membership.organisation_id=obligation.organisation_id
    join public.club_products product on product.id=membership.product_id and product.organisation_id=membership.organisation_id
    where obligation.organisation_id=org_id and (arrangement.state='active' or obligation.arrangement_id is null) and obligation.frequency='monthly'
      and obligation.payment_method_family in ('recurring_card','direct_debit','cash')
      and product.kind='membership' and product.billing='recurring' and not product.is_lifetime and coalesce(product.duration_days,0) not in (1,7)
      and obligation.next_due_at<=p_as_of and obligation.state not in ('paid','recovered','cancelled','waived')
      and not exists(select 1 from public.club_membership_shared_contracts contract
        where contract.organisation_id=obligation.organisation_id and contract.membership_id=obligation.membership_id
          and contract.imported and contract.provider_reconciliation_state='pending')
    order by obligation.next_due_at,obligation.id for update of obligation loop
    prior_paid:=public.club_madhouse_has_verified_previous_period_payment(org_id,o.membership_id,o.arrangement_id,o.next_due_at);
    select exists(select 1 from public.club_membership_legacy_payment_coverage_review review
      join public.club_provider_financial_transactions review_transaction on review_transaction.id=review.provider_transaction_id
        and review_transaction.organisation_id=review.organisation_id
      where review.organisation_id=org_id and review.review_state='open'
        and o.membership_id=any(review.candidate_membership_ids)
        and greatest(coalesce(review_transaction.charge_date::timestamp at time zone 'Europe/London','-infinity'::timestamptz),
          coalesce(review_transaction.provider_status_updated_at,review_transaction.provider_created_at,review_transaction.imported_at,'-infinity'::timestamptz))
          between o.next_due_at-interval '7 days' and p_as_of+interval '7 days') into review_pending;
    review_pending:=review_pending or exists(select 1 from public.club_madhouse_legacy_due_evidence(p_as_of) evidence
      where evidence.membership_id=o.membership_id and evidence.due_at between o.next_due_at-interval '1 day' and o.next_due_at+interval '1 day'
        and (evidence.provider_count<>1 or evidence.candidate_count<>1));

    if o.state='upcoming' then
      update public.club_membership_billing_obligations set state='due',updated_at=now() where id=o.id;
    end if;
    -- The former `review_pending and not prior_paid` guard allowed a member
    -- with a verified prior period to be suspended while a current payment
    -- attempt was unresolved. Any current-period ambiguity now wins.
    if review_pending then
      -- Current-period provider evidence has one or more candidate memberships
      -- awaiting resolution. Keep the obligation visible as due, but do not
      -- assert non-payment or suspend access from ambiguity.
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
        if o.user_id is not null then
          insert into public.club_membership_payment_access_suspensions(organisation_id,membership_id,user_id,obligation_id)
          values(org_id,o.membership_id,o.user_id,o.id) on conflict(obligation_id) do update set active=true,cleared_at=null;
        end if;
        suspended:=suspended+1;
      end if;
    else
      update public.club_membership_billing_obligations set state='overdue',failure_reason=coalesce(failure_reason,'No verified payment covers the previous billing period'),
        recovery_exhausted_at=coalesce(recovery_exhausted_at,p_as_of),updated_at=now() where id=o.id and state<>'overdue';
      if o.user_id is not null then
        insert into public.club_membership_payment_access_suspensions(organisation_id,membership_id,user_id,obligation_id)
        values(org_id,o.membership_id,o.user_id,o.id) on conflict(obligation_id) do update set active=true,cleared_at=null;
      end if;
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
  for refresh_customer_id in
    select distinct linked.customer_id from (
      select customer.id as customer_id
      from public.club_membership_billing_obligations obligation
      join public.club_membership_holders holder on holder.organisation_id=obligation.organisation_id
        and holder.membership_id=obligation.membership_id
      join public.club_customers customer on customer.organisation_id=holder.organisation_id
        and (customer.id=holder.customer_id or (customer.user_id is not null and customer.user_id=holder.user_id))
      where obligation.organisation_id=org_id and obligation.state in ('grace','overdue','paid','recovered')
      union
      select contract.responsible_payer_customer_id from public.club_membership_billing_obligations obligation
      join public.club_membership_shared_contracts contract on contract.organisation_id=obligation.organisation_id
        and contract.membership_id=obligation.membership_id
      where obligation.organisation_id=org_id and obligation.state in ('grace','overdue','paid','recovered')
        and contract.responsible_payer_customer_id is not null
    ) linked
  loop
    perform public.club_refresh_customer_access_projection(org_id,refresh_customer_id);
  end loop;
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
declare definition text; original text; replacement text; begin_position integer;
begin
  select pg_get_functiondef('public.club_refresh_customer_access_projection(uuid,uuid)'::regprocedure) into definition;
  if position('grace_eligible boolean' in definition)=0 then
    begin_position:=strpos(lower(definition),E'\nbegin\n');
    if begin_position=0 then raise exception 'Projection declaration boundary changed; refusing unsafe access patch'; end if;
    definition:=overlay(definition placing E'  grace_until timestamptz; grace_eligible boolean:=false;\n' from begin_position+1 for 0);
  end if;
  original:='select o.state into grace from public.club_membership_billing_obligations o where o.organisation_id=p_organisation_id and o.membership_id=selected.id order by o.next_due_at desc limit 1;';
  replacement:=$q$select o.state,case when o.state in ('grace','overdue') then greatest(o.grace_expires_at,coalesce((select max(extension.new_grace_expires_at) from public.club_membership_payment_grace_extensions extension
      left join public.club_membership_payment_grace_extension_closures closure on closure.extension_id=extension.id
      where extension.organisation_id=o.organisation_id and extension.obligation_id=o.id and closure.extension_id is null),o.grace_expires_at)) else null end into grace,grace_until
    from public.club_membership_billing_obligations o where o.organisation_id=p_organisation_id and o.membership_id=selected.id order by o.next_due_at desc limit 1;
  select exists(select 1 from public.club_membership_billing_obligations current
    join public.club_memberships membership on membership.id=current.membership_id and membership.organisation_id=current.organisation_id
    join public.club_products product on product.id=membership.product_id and product.organisation_id=membership.organisation_id
    where current.organisation_id=p_organisation_id and current.membership_id=selected.id
      and (current.state='grace' or (p_organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid and current.state='overdue'))
      and greatest(current.grace_expires_at,coalesce((select max(extension.new_grace_expires_at) from public.club_membership_payment_grace_extensions extension
        left join public.club_membership_payment_grace_extension_closures closure on closure.extension_id=extension.id
        where extension.organisation_id=current.organisation_id and extension.obligation_id=current.id and closure.extension_id is null),current.grace_expires_at))>now()
      and ((p_organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid and current.arrangement_id is null)
        or exists(select 1 from public.club_membership_billing_arrangements arrangement
          where arrangement.id=current.arrangement_id and arrangement.organisation_id=current.organisation_id and arrangement.state='active'))
      and current.frequency='monthly' and current.payment_method_family in ('recurring_card','direct_debit','cash')
      and product.kind='membership' and product.billing='recurring' and not product.is_lifetime and coalesce(product.duration_days,0) not in (1,7)
      and not exists(select 1 from public.club_membership_shared_contracts contract where contract.organisation_id=current.organisation_id
        and contract.membership_id=current.membership_id and contract.imported and contract.provider_reconciliation_state='pending')
      and (p_organisation_id<>'fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid
        or public.club_madhouse_has_verified_previous_period_payment(p_organisation_id,current.membership_id,current.arrangement_id,current.next_due_at))) into grace_eligible;
  if p_organisation_id<>'fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid then grace_until:=null; grace_eligible:=false; end if;$q$;
  if position(replacement in definition)=0 then
    if position(original in definition)=0 then raise exception 'Projection grace lookup changed; refusing unsafe access patch'; end if;
    definition:=replace(definition,original,replacement);
  end if;
  original:='select exists(select 1 from public.club_membership_payment_access_suspensions s join public.club_membership_billing_policies bp on bp.organisation_id=s.organisation_id and bp.access_suspension_enabled where s.organisation_id=p_organisation_id and s.membership_id=selected.id and s.active) into suspended;';
  replacement:=$q$select (
    exists(select 1 from public.club_membership_payment_access_suspensions s join public.club_membership_billing_policies bp on bp.organisation_id=s.organisation_id and bp.access_suspension_enabled where s.organisation_id=p_organisation_id and s.membership_id=selected.id and s.active)
    or (p_organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid and exists(select 1 from public.club_membership_billing_obligations overdue join public.club_membership_billing_policies bp on bp.organisation_id=overdue.organisation_id and bp.access_suspension_enabled where overdue.organisation_id=p_organisation_id and overdue.membership_id=selected.id and overdue.state='overdue'))
  ) and not (p_organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid and exists(
    select 1 from public.club_membership_billing_obligations current
    join public.club_memberships membership on membership.id=current.membership_id and membership.organisation_id=current.organisation_id
    join public.club_products product on product.id=membership.product_id and product.organisation_id=membership.organisation_id
    where current.organisation_id=p_organisation_id and current.membership_id=selected.id and current.state in ('grace','overdue')
      and greatest(current.grace_expires_at,coalesce((select max(extension.new_grace_expires_at) from public.club_membership_payment_grace_extensions extension
        left join public.club_membership_payment_grace_extension_closures closure on closure.extension_id=extension.id
        where extension.organisation_id=current.organisation_id and extension.obligation_id=current.id and closure.extension_id is null),current.grace_expires_at))>now()
      and public.club_madhouse_has_verified_previous_period_payment(p_organisation_id,current.membership_id,current.arrangement_id,current.next_due_at)
  )) into suspended;$q$;
  if position(replacement in definition)=0 then
    if position(original in definition)=0 then raise exception 'Projection suspension lookup changed; refusing unsafe access patch'; end if;
    definition:=replace(definition,original,replacement);
  end if;
  original:='(candidate.id is null or not exists(select 1 from public.club_membership_payment_access_suspensions s where s.organisation_id=p_organisation_id and s.membership_id=candidate.id and s.active))) desc,';
  replacement:='(candidate.id is null or (not exists(select 1 from public.club_membership_payment_access_suspensions s where s.organisation_id=p_organisation_id and s.membership_id=candidate.id and s.active) and (p_organisation_id<>''fa44592a-1593-4ad3-a621-63a4a4bcbceb''::uuid or not exists(select 1 from public.club_membership_billing_obligations overdue where overdue.organisation_id=p_organisation_id and overdue.membership_id=candidate.id and overdue.state=''overdue''))))) desc,';
  if position(replacement in definition)=0 then
    if position(original in definition)=0 then raise exception 'Projection membership priority changed; refusing unsafe access patch'; end if;
    definition:=replace(definition,original,replacement);
  end if;
  original:='if selected.source=''active_staff'' then state:=''active''; why:=''active_staff''; allowed:=true;';
  replacement:='if selected.source=''active_staff'' then grace_until:=null; grace_eligible:=false; state:=''active''; why:=''active_staff''; allowed:=true;';
  if position(replacement in definition)=0 then
    if position(original in definition)=0 then raise exception 'Staff candidate override changed; refusing unsafe grace cleanup'; end if;
    definition:=replace(definition,original,replacement);
  end if;
  original:=E'if is_active_staff then\n      allowed:=true; state:=''active''; why:=''active_staff'';';
  replacement:=E'if is_active_staff then\n      grace_until:=null; grace_eligible:=false; allowed:=true; state:=''active''; why:=''active_staff'';';
  if position(replacement in definition)=0 then
    if position(original in definition)=0 then raise exception 'Staff fallback override changed; refusing unsafe grace cleanup'; end if;
    definition:=replace(definition,original,replacement);
  end if;
  original:='elsif selected.ends_at is not null and selected.ends_at<=now() then state:=''expired''; why:=''membership_expired'';';
  replacement:='elsif (grace_until is not null and grace_until<=now()) or (selected.ends_at is not null and selected.ends_at<=now() and not grace_eligible) then state:=''expired''; why:=''membership_expired'';';
  if position(replacement in definition)=0 then
    if position(original in definition)=0 then raise exception 'Projection expiry branch changed; refusing unsafe access patch'; end if;
    definition:=replace(definition,original,replacement);
  end if;
  original:='values(p_organisation_id,p_customer_id,selected.id,allowed,state,why,selected.starts_at,selected.ends_at,grace,selected.scope,coalesce(selected.location_ids,''{}''),selected.source,now())';
  replacement:='values(p_organisation_id,p_customer_id,selected.id,allowed,state,why,selected.starts_at,coalesce(grace_until,selected.ends_at),grace,selected.scope,coalesce(selected.location_ids,''{}''),selected.source,now())';
  if position(replacement in definition)=0 then
    if position(original in definition)=0 then raise exception 'Projection validity write changed; refusing unsafe access patch'; end if;
    definition:=replace(definition,original,replacement);
  end if;
  execute definition;
end;
$projection_patch$;

do $postflight$
declare definition text; evaluator_definition text; org_id uuid; method_name text; baseline timestamptz:=timestamptz '2026-12-27 12:00:00+00';
begin
  select id into strict org_id from public.club_organisations where slug='madhouse-gym';
  select pg_get_functiondef('public.club_refresh_customer_access_projection(uuid,uuid)'::regprocedure) into definition;
  if position('grace_eligible' in definition)=0 or position('club_madhouse_has_verified_previous_period_payment' in definition)=0
    or position('staff_locations' in definition)=0 or position('is_active_staff' in definition)=0
    or position('selected.source=''active_staff'' then grace_until:=null; grace_eligible:=false;' in definition)=0
    or position('grace_until:=null; grace_eligible:=false; allowed:=true; state:=''active''; why:=''active_staff'';' in definition)=0
    or position('if p_organisation_id<>''fa44592a-1593-4ad3-a621-63a4a4bcbceb''::uuid then grace_until:=null; grace_eligible:=false; end if;' in definition)=0
    or position('selected.source=''active_staff''' in definition)=0
    or position('club_membership_shared_contracts' in definition)=0 then
    raise exception 'Grace access proof or staff/shared-membership projection preservation failed';
  end if;
  select pg_get_functiondef('public.club_evaluate_madhouse_recurring_grace(timestamptz)'::regprocedure) into evaluator_definition;
  if position('legacy-allocation:' in evaluator_definition)=0 or position('club_refresh_customer_access_projection' in evaluator_definition)=0
    or position('product.kind=''membership''' in evaluator_definition)=0 or position('duration_days' in evaluator_definition)=0 then
    raise exception 'Legacy recovery, access refresh, or pass exclusion postflight failed';
  end if;
  if has_function_privilege('anon','public.club_evaluate_madhouse_recurring_grace(timestamptz)','execute') then
    raise exception 'Service-only grace evaluator is exposed publicly';
  end if;
  foreach method_name in array array['recurring_card','direct_debit','cash'] loop
    if public.club_membership_grace_expires_at(org_id,method_name,baseline) is distinct from baseline+interval '7 days' then
      raise exception 'Madhouse seven-day grace policy failed for %',method_name;
    end if;
  end loop;
end;
$postflight$;
commit;
