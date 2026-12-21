-- Allocate a provider-verified legacy recurring payment to one existing
-- membership. This path never creates or changes a billing arrangement.
begin;
set local lock_timeout='5s';
set local statement_timeout='60s';

do $preflight$
begin
  if to_regclass('public.club_provider_financial_transactions') is null
     or to_regclass('public.club_provider_customer_identity_links') is null
     or to_regclass('public.club_gocardless_account_events') is null
     or to_regclass('public.club_legacy_membership_review') is null
     or to_regclass('public.club_member_import_rows') is null
     or to_regclass('public.club_membership_holders') is null
     or to_regclass('public.club_membership_shared_contracts') is null
     or to_regclass('public.club_entitlement_grants') is null
     or to_regclass('public.club_memberships') is null
     or to_regclass('public.club_audit_events') is null then
    raise exception 'Legacy payment allocation prerequisites are missing';
  end if;
  if not exists(select 1 from information_schema.columns where table_schema='public' and table_name='club_provider_financial_transactions' and column_name='provider_subscription_reference')
     or not exists(select 1 from information_schema.columns where table_schema='public' and table_name='club_provider_financial_transactions' and column_name='r12_duplicate')
     or not exists(select 1 from information_schema.columns where table_schema='public' and table_name='club_memberships' and column_name='end_requested_at')
     or not exists(select 1 from information_schema.columns where table_schema='public' and table_name='club_membership_shared_contracts' and column_name='paid_through_date') then
    raise exception 'Legacy payment allocation columns do not match the reviewed Production schema';
  end if;
end;
$preflight$;

create table if not exists public.club_membership_legacy_payment_allocations (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.club_organisations(id) on delete cascade,
  provider_transaction_id uuid not null references public.club_provider_financial_transactions(id) on delete restrict,
  provider_type text not null check(provider_type in ('stripe','gocardless')),
  provider_account_key text not null,
  provider_transaction_reference text not null,
  membership_id uuid not null,
  customer_id uuid not null,
  coverage_start_at timestamptz not null,
  coverage_end_at timestamptz not null,
  amount_minor integer not null check(amount_minor>0),
  currency text not null check(currency='GBP'),
  provider_evidence jsonb not null check(jsonb_typeof(provider_evidence)='object'),
  allocated_by uuid references auth.users(id) on delete restrict,
  reason text not null check(length(btrim(reason)) between 10 and 500),
  allocated_at timestamptz not null default now(),
  ends_at_before timestamptz,
  ends_at_after timestamptz not null,
  entitlement_snapshot jsonb not null default '[]'::jsonb,
  shared_paid_through_before date,
  shared_paid_through_after date,
  reversed_at timestamptz,
  reversal_reason text,
  unique(organisation_id,provider_transaction_id),
  unique(organisation_id,provider_type,provider_account_key,provider_transaction_reference),
  foreign key(membership_id,organisation_id) references public.club_memberships(id,organisation_id) on delete restrict,
  foreign key(customer_id,organisation_id) references public.club_customers(id,organisation_id) on delete restrict,
  check(coverage_end_at>coverage_start_at)
);
alter table public.club_membership_legacy_payment_allocations enable row level security;
revoke all on public.club_membership_legacy_payment_allocations from public,anon,authenticated,service_role;

create table if not exists public.club_membership_legacy_payment_coverage_review (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.club_organisations(id) on delete cascade,
  provider_transaction_id uuid not null references public.club_provider_financial_transactions(id) on delete restrict,
  reason_code text not null,
  candidate_membership_ids uuid[] not null default '{}',
  provider_evidence jsonb not null default '{}'::jsonb,
  review_state text not null default 'open' check(review_state in ('open','resolved','dismissed')),
  last_checked_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  unique(organisation_id,provider_transaction_id)
);
alter table public.club_membership_legacy_payment_coverage_review enable row level security;
revoke all on public.club_membership_legacy_payment_coverage_review from public,anon,authenticated,service_role;

create table if not exists public.club_membership_legacy_payment_coverage_audit (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.club_organisations(id) on delete cascade,
  provider_transaction_id uuid not null references public.club_provider_financial_transactions(id) on delete restrict,
  membership_id uuid not null,
  actor_user_id uuid,
  action text not null check(action in ('allocated','reversed','restored')),
  reason text not null,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  foreign key(membership_id,organisation_id) references public.club_memberships(id,organisation_id) on delete restrict
);
alter table public.club_membership_legacy_payment_coverage_audit enable row level security;
revoke all on public.club_membership_legacy_payment_coverage_audit from public,anon,authenticated,service_role;
create or replace function public.club_reject_legacy_coverage_audit_mutation()
returns trigger language plpgsql security definer set search_path=pg_catalog,public as $$
begin raise exception 'Legacy payment coverage audit is append-only' using errcode='55000'; end;
$$;
revoke all on function public.club_reject_legacy_coverage_audit_mutation() from public,anon,authenticated,service_role;
drop trigger if exists club_legacy_coverage_audit_append_only on public.club_membership_legacy_payment_coverage_audit;
create trigger club_legacy_coverage_audit_append_only before update or delete
on public.club_membership_legacy_payment_coverage_audit for each row
execute function public.club_reject_legacy_coverage_audit_mutation();

create or replace function public.club_allocate_verified_legacy_membership_payment(
  p_actor_user_id uuid,
  p_organisation_id uuid,
  p_provider_transaction_id uuid,
  p_membership_id uuid,
  p_coverage_start_at timestamptz,
  p_coverage_end_at timestamptz,
  p_provider_evidence jsonb,
  p_reason text
) returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare
  actor_role text;
  tx public.club_provider_financial_transactions%rowtype;
  membership_row public.club_memberships%rowtype;
  customer_row public.club_customers%rowtype;
  product_row public.club_products%rowtype;
  prior public.club_membership_legacy_payment_allocations%rowtype;
  expected_amount integer[];
  expected_interval text[];
  expected_period_end timestamptz;
  candidate_ids uuid[];
  ends_after timestamptz;
  grant_snapshot jsonb;
  grants_updated integer:=0;
  paid_through date;
  prior_shared_paid_through date;
  system_actor boolean:=false;
begin
  system_actor:=p_actor_user_id is null and coalesce(p_reason,'') like 'Signed verified provider webhook:%';
  if auth.role() is distinct from 'service_role' or (p_actor_user_id is null and not system_actor)
     or p_organisation_id is distinct from 'fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid
     or p_coverage_start_at is null or p_coverage_end_at<=p_coverage_start_at
     or jsonb_typeof(coalesce(p_provider_evidence,'{}'::jsonb))<>'object'
     or length(btrim(coalesce(p_reason,''))) not between 10 and 500 then
    raise exception 'Legacy payment allocation request is invalid' using errcode='22023';
  end if;
  if system_actor then actor_role:='system';
  else
    select role into actor_role from public.club_members where organisation_id=p_organisation_id
      and user_id=p_actor_user_id and active and role in ('owner','gym_admin') limit 1;
    if actor_role is null then raise exception 'Legacy payment allocation is not permitted' using errcode='42501'; end if;
  end if;

  select * into tx from public.club_provider_financial_transactions where id=p_provider_transaction_id
    and organisation_id=p_organisation_id for update;
  if not found then raise exception 'Imported provider payment was not found' using errcode='23503'; end if;
  if tx.provider_type='stripe' then
    if tx.provider_account_key not in ('madhouse_franchise','madhouse_products_services')
       or tx.event_kind<>'payment' or tx.provider_status<>'succeeded' or coalesce(tx.r12_duplicate,false)
       or nullif(tx.invoice_reference,'') is null
       or p_provider_evidence->>'invoice_reference' is distinct from tx.invoice_reference
       or p_provider_evidence->>'billing_reason'<>'subscription_cycle'
       or nullif(p_provider_evidence->>'subscription_reference','') is null then
      raise exception 'Payment is not an exact, unduplicated recurring Stripe invoice' using errcode='23514';
    end if;
    if exists(select 1 from public.club_provider_financial_transactions reversal
      where reversal.organisation_id=tx.organisation_id and reversal.provider_type='stripe'
        and reversal.provider_account_key=tx.provider_account_key and reversal.event_kind in ('refund','dispute')
        and (reversal.charge_reference=tx.charge_reference
          or reversal.payment_intent_reference=tx.payment_intent_reference
          or reversal.invoice_reference=tx.invoice_reference)
        and ((reversal.event_kind='dispute' and lower(coalesce(reversal.provider_status,''))<>'won')
          or (reversal.event_kind='refund' and (select coalesce(sum(refund.amount_minor),0)
            from public.club_provider_financial_transactions refund
           where refund.organisation_id=tx.organisation_id and refund.provider_type='stripe'
             and refund.provider_account_key=tx.provider_account_key and refund.event_kind='refund'
             and refund.provider_status='succeeded'
             and (refund.charge_reference=tx.charge_reference
               or refund.payment_intent_reference=tx.payment_intent_reference
               or refund.invoice_reference=tx.invoice_reference))>=tx.amount_minor))) then
      raise exception 'A matching refund or dispute prevents membership coverage allocation' using errcode='23514';
    end if;
  elsif tx.provider_type='gocardless' then
    if tx.provider_account_key not in ('carlton','rotherham') or tx.provider_status<>'paid_out'
       or tx.provider_mandate_reference is null or tx.charge_date is null
       or tx.provider_mandate_reference is distinct from p_provider_evidence->>'mandate_reference'
       or tx.provider_subscription_reference is null
       or tx.provider_subscription_reference is distinct from p_provider_evidence->>'provider_subscription_reference'
       or tx.charge_date is distinct from (p_coverage_start_at at time zone 'Europe/London')::date then
      raise exception 'Payment is not an exact paid-out GoCardless mandate payment' using errcode='23514';
    end if;
  else
    raise exception 'Unsupported payment provider' using errcode='23514';
  end if;
  if tx.amount_minor<=0 or upper(tx.currency)<>'GBP'
     or p_provider_evidence->>'provider_transaction_reference' is distinct from tx.provider_transaction_reference
     or p_provider_evidence->>'provider_customer_reference' is distinct from tx.provider_customer_reference
     or p_provider_evidence->>'amount_minor' is distinct from tx.amount_minor::text
     or upper(p_provider_evidence->>'currency')<>'GBP' then
    raise exception 'Provider payment evidence does not match the imported amount, currency or references' using errcode='23514';
  end if;
  if (select count(*) from public.club_provider_customer_identity_links link
      where link.organisation_id=p_organisation_id and link.provider_type=tx.provider_type
        and link.provider_account_key=tx.provider_account_key
        and link.provider_customer_reference=tx.provider_customer_reference)<>1 then
    raise exception 'Provider customer does not have one verified R12 identity link' using errcode='23514';
  end if;
  select customer.* into customer_row from public.club_provider_customer_identity_links link
  join public.club_customers customer on customer.id=link.customer_id and customer.organisation_id=link.organisation_id
   where link.organisation_id=p_organisation_id and link.provider_type=tx.provider_type
     and link.provider_account_key=tx.provider_account_key
     and link.provider_customer_reference=tx.provider_customer_reference;
  if tx.customer_id is not null and tx.customer_id<>customer_row.id then
    raise exception 'Provider transaction customer conflicts with its verified identity link' using errcode='23514';
  end if;

  select array_agg(distinct m0.id order by m0.id) into candidate_ids
  from public.club_legacy_membership_review review
  join public.club_member_import_rows source_row on source_row.id=review.import_row_id and source_row.organisation_id=review.organisation_id
  join public.club_memberships m0 on m0.id=source_row.imported_membership_id and m0.organisation_id=source_row.organisation_id
  join public.club_products product on product.id=m0.product_id and product.organisation_id=m0.organisation_id
  where review.organisation_id=p_organisation_id and review.review_state='reviewed'
    and review.person_identity_state='verified' and review.billing_evidence_state='verified'
    and review.verified_recurring_amount_minor=tx.amount_minor and review.billing_interval in ('weekly','fortnightly','monthly','quarterly','annual')
    and public.club_next_membership_billing_due(p_coverage_start_at,review.billing_interval)=p_coverage_end_at
    and product.kind='membership' and product.billing='recurring' and not product.is_lifetime
    and m0.status in ('active','expired') and m0.ended_at is null and m0.end_requested_at is null
    and (review.customer_id=customer_row.id or review.responsible_payer_customer_id=customer_row.id
      or exists(select 1 from public.club_membership_shared_contracts shared
        where shared.membership_id=m0.id and shared.organisation_id=p_organisation_id and shared.responsible_payer_customer_id=customer_row.id))
    and (exists(select 1 from public.club_membership_holders holder where holder.membership_id=m0.id
        and holder.organisation_id=p_organisation_id
        and (holder.customer_id=customer_row.id or (customer_row.user_id is not null and holder.user_id=customer_row.user_id)))
      or exists(select 1 from public.club_membership_shared_contracts shared where shared.membership_id=m0.id
        and shared.organisation_id=p_organisation_id and shared.responsible_payer_customer_id=customer_row.id));
  if p_membership_id is null then
    if coalesce(cardinality(candidate_ids),0)<>1 then
      insert into public.club_membership_legacy_payment_coverage_review(
        organisation_id,provider_transaction_id,reason_code,candidate_membership_ids,provider_evidence,review_state,last_checked_at)
      values(p_organisation_id,tx.id,
        case when coalesce(cardinality(candidate_ids),0)=0 then 'no_verified_membership_match' else 'multiple_memberships_need_manager_match' end,
        coalesce(candidate_ids,'{}'::uuid[]),p_provider_evidence,'open',now())
      on conflict(organisation_id,provider_transaction_id) do update set reason_code=excluded.reason_code,
        candidate_membership_ids=excluded.candidate_membership_ids,provider_evidence=excluded.provider_evidence,
        review_state=case when club_membership_legacy_payment_coverage_review.review_state='resolved' then 'resolved' else 'open' end,
        last_checked_at=now();
      return jsonb_build_object('allocated',false,
        'reason',case when coalesce(cardinality(candidate_ids),0)=0 then 'no_verified_membership_match' else 'multiple_memberships_need_manager_match' end,
        'candidate_membership_ids',coalesce(to_jsonb(candidate_ids),'[]'::jsonb));
    end if;
    p_membership_id:=candidate_ids[1];
  elsif not coalesce(candidate_ids,'{}'::uuid[]) @> array[p_membership_id] then
    return jsonb_build_object('allocated',false,'reason','selected_membership_does_not_match_verified_contract');
  end if;

  select * into membership_row from public.club_memberships where id=p_membership_id
    and organisation_id=p_organisation_id for update;
  if not found or membership_row.status not in ('active','expired')
     or membership_row.ended_at is not null or membership_row.end_requested_at is not null then
    raise exception 'Selected membership is ended or cancellation was requested' using errcode='23514';
  end if;
  select * into product_row from public.club_products where id=membership_row.product_id and organisation_id=p_organisation_id;
  if not found or product_row.kind<>'membership' or product_row.billing<>'recurring' or product_row.is_lifetime then
    raise exception 'Selected product is not a recurring membership' using errcode='23514';
  end if;
  if not exists(select 1 from public.club_membership_holders holder where holder.membership_id=membership_row.id
      and holder.organisation_id=p_organisation_id
      and (holder.customer_id=customer_row.id or (customer_row.user_id is not null and holder.user_id=customer_row.user_id)))
     and not exists(select 1 from public.club_membership_shared_contracts shared where shared.membership_id=membership_row.id
      and shared.organisation_id=p_organisation_id and shared.responsible_payer_customer_id=customer_row.id) then
    raise exception 'Provider payer is not a holder or recorded household payer for this membership' using errcode='23514';
  end if;
  select array_agg(distinct review.verified_recurring_amount_minor),
         array_agg(distinct review.billing_interval)
    into expected_amount,expected_interval
  from public.club_legacy_membership_review review
  join public.club_member_import_rows source_row on source_row.id=review.import_row_id
    and source_row.organisation_id=review.organisation_id
  where review.organisation_id=p_organisation_id and source_row.imported_membership_id=membership_row.id
    and review.review_state='reviewed' and review.person_identity_state='verified'
    and review.billing_evidence_state='verified' and review.verified_recurring_amount_minor is not null
    and (review.customer_id=customer_row.id or review.responsible_payer_customer_id=customer_row.id);
  if coalesce(cardinality(expected_amount),0)<>1 or expected_amount[1]<>tx.amount_minor
     or coalesce(cardinality(expected_interval),0)<>1
     or public.club_next_membership_billing_due(p_coverage_start_at,expected_interval[1])<>p_coverage_end_at then
    raise exception 'Historical agreed recurring amount or cadence is missing, conflicting, or does not match this payment' using errcode='23514';
  end if;
  expected_period_end:=public.club_next_membership_billing_due(p_coverage_start_at,expected_interval[1]);
  if expected_period_end is null or expected_period_end<>p_coverage_end_at then
    raise exception 'Provider billing period does not match the reviewed membership cadence' using errcode='23514';
  end if;

  select * into prior from public.club_membership_legacy_payment_allocations
    where organisation_id=p_organisation_id and provider_transaction_id=tx.id for update;
  if found then
    if prior.membership_id<>membership_row.id or prior.coverage_start_at<>p_coverage_start_at
       or prior.coverage_end_at<>p_coverage_end_at then
      raise exception 'Provider payment is already allocated to different membership coverage' using errcode='23505';
    end if;
    return jsonb_build_object('allocated',true,'already_allocated',true,'membership_id',prior.membership_id,
      'ends_at',prior.ends_at_after);
  end if;

  ends_after:=greatest(coalesce(membership_row.ends_at,membership_row.starts_at),p_coverage_end_at);
  select shared.paid_through_date into prior_shared_paid_through
    from public.club_membership_shared_contracts shared where shared.membership_id=membership_row.id
      and shared.organisation_id=p_organisation_id;
  select coalesce(jsonb_agg(jsonb_build_object('grant_id',grant_row.id,'ends_at',grant_row.ends_at)),'[]'::jsonb)
    into grant_snapshot from public.club_entitlement_grants grant_row
   where grant_row.membership_id=membership_row.id and grant_row.organisation_id=p_organisation_id;
  paid_through:=((p_coverage_end_at-interval '1 microsecond') at time zone 'Europe/London')::date;
  insert into public.club_membership_legacy_payment_allocations(
    organisation_id,provider_transaction_id,provider_type,provider_account_key,provider_transaction_reference,
    membership_id,customer_id,coverage_start_at,coverage_end_at,amount_minor,currency,provider_evidence,
    allocated_by,reason,ends_at_before,ends_at_after,entitlement_snapshot,
    shared_paid_through_before,shared_paid_through_after
  ) values(p_organisation_id,tx.id,tx.provider_type,tx.provider_account_key,tx.provider_transaction_reference,
    membership_row.id,customer_row.id,p_coverage_start_at,p_coverage_end_at,tx.amount_minor,'GBP',p_provider_evidence,
    p_actor_user_id,btrim(p_reason),membership_row.ends_at,ends_after,grant_snapshot,
    prior_shared_paid_through,paid_through);
  update public.club_memberships set ends_at=ends_after,
    status=case when status='expired' and p_coverage_end_at>now() then 'active' else status end,updated_at=now()
   where id=membership_row.id and organisation_id=p_organisation_id
     and (ends_at is distinct from ends_after or (status='expired' and p_coverage_end_at>now()));
  update public.club_entitlement_grants set ends_at=ends_after
   where membership_id=membership_row.id and organisation_id=p_organisation_id and ends_at is distinct from ends_after;
  get diagnostics grants_updated=row_count;
  update public.club_membership_shared_contracts set paid_through_date=greatest(coalesce(paid_through_date,paid_through),paid_through),updated_at=now()
   where membership_id=membership_row.id and organisation_id=p_organisation_id;
  if not system_actor then
    insert into public.club_audit_events(organisation_id,actor_user_id,actor_role,action,target_type,target_id,reason,metadata)
    values(p_organisation_id,p_actor_user_id,actor_role,'membership.legacy_payment_coverage_allocated','membership',membership_row.id,btrim(p_reason),
      jsonb_build_object('provider_type',tx.provider_type,'provider_account_key',tx.provider_account_key,
        'provider_transaction_id',tx.id,'provider_transaction_reference',tx.provider_transaction_reference,
        'coverage_start_at',p_coverage_start_at,'coverage_end_at',p_coverage_end_at,'amount_minor',tx.amount_minor,
        'ends_at_before',membership_row.ends_at,'ends_at_after',ends_after,'entitlements_updated',grants_updated));
  end if;
  insert into public.club_membership_legacy_payment_coverage_audit(
    organisation_id,provider_transaction_id,membership_id,actor_user_id,action,reason,metadata)
  values(p_organisation_id,tx.id,membership_row.id,p_actor_user_id,'allocated',btrim(p_reason),
    jsonb_build_object('provider_type',tx.provider_type,'provider_account_key',tx.provider_account_key,
      'provider_transaction_reference',tx.provider_transaction_reference,'coverage_start_at',p_coverage_start_at,
      'coverage_end_at',p_coverage_end_at,'amount_minor',tx.amount_minor));
  update public.club_membership_legacy_payment_coverage_review set review_state='resolved',last_checked_at=now()
    where organisation_id=p_organisation_id and provider_transaction_id=tx.id;
  return jsonb_build_object('allocated',true,'already_allocated',false,'membership_id',membership_row.id,
    'ends_at',ends_after,'entitlements_updated',grants_updated);
end;
$$;
alter function public.club_allocate_verified_legacy_membership_payment(uuid,uuid,uuid,uuid,timestamptz,timestamptz,jsonb,text) owner to postgres;
revoke all on function public.club_allocate_verified_legacy_membership_payment(uuid,uuid,uuid,uuid,timestamptz,timestamptz,jsonb,text) from public,anon,authenticated;
grant execute on function public.club_allocate_verified_legacy_membership_payment(uuid,uuid,uuid,uuid,timestamptz,timestamptz,jsonb,text) to service_role;

-- A signed GoCardless webhook can refresh an already-imported external payment
-- without taking collection ownership. Unimported payments are picked up by the
-- next read-only provider history import instead.
create or replace function public.club_reconcile_gocardless_legacy_membership_webhook(p_provider_event_key text)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare event_row public.club_gocardless_account_events%rowtype;
  tx public.club_provider_financial_transactions%rowtype;
  candidate_ids uuid[]; review_row public.club_legacy_membership_review%rowtype;
  resolved_customer_id uuid; coverage_start timestamptz; coverage_end timestamptz;
  allocation_result jsonb;
begin
  if auth.role() is distinct from 'service_role' or nullif(btrim(p_provider_event_key),'') is null then
    raise exception 'Signed GoCardless event reconciliation is not permitted' using errcode='42501';
  end if;
  select * into event_row from public.club_gocardless_account_events where provider_event_key=p_provider_event_key
    and organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid
    and resource_type='payments' order by received_at desc limit 1;
  if not found then return jsonb_build_object('extended',false,'reason','webhook_observation_not_found'); end if;
  select * into tx from public.club_provider_financial_transactions where organisation_id=event_row.organisation_id
    and provider_type='gocardless' and provider_account_key=event_row.account_key
    and provider_transaction_reference=event_row.resource_id for update;
  if not found then return jsonb_build_object('extended',false,'reason','payment_not_yet_imported'); end if;
  if (event_row.customer_id is not null and event_row.customer_id is distinct from tx.provider_customer_reference)
     or (event_row.mandate_id is not null and event_row.mandate_id is distinct from tx.provider_mandate_reference)
     or (event_row.subscription_id is not null and event_row.subscription_id is distinct from tx.provider_subscription_reference)
     or (event_row.amount_minor is not null and event_row.amount_minor is distinct from tx.amount_minor)
     or (event_row.currency is not null and event_row.currency is distinct from tx.currency) then
    return jsonb_build_object('extended',false,'reason','signed_event_does_not_match_imported_provider_payment');
  end if;
  if (tx.provider_status='paid_out' and event_row.provider_status not in ('paid_out','refunded','charged_back'))
     or (tx.provider_status in ('refunded','charged_back') and event_row.provider_status not in ('refunded','charged_back'))
     or (tx.provider_status_updated_at is not null and event_row.occurred_at<tx.provider_status_updated_at
       and event_row.provider_status is distinct from tx.provider_status) then
    return jsonb_build_object('extended',false,'reason','stale_provider_event_ignored');
  end if;
  update public.club_provider_financial_transactions set provider_status=event_row.provider_status,
    charge_date=coalesce(event_row.charge_date,charge_date),provider_status_updated_at=event_row.occurred_at,last_seen_at=now()
   where id=tx.id and organisation_id=tx.organisation_id;
  if event_row.provider_status<>'paid_out' or tx.charge_date is null or tx.provider_subscription_reference is null then
    return jsonb_build_object('extended',false,'reason','provider_payment_not_paid_out_or_period_incomplete');
  end if;
  select link.customer_id into resolved_customer_id from public.club_provider_customer_identity_links link
   where link.organisation_id=tx.organisation_id and link.provider_type='gocardless'
     and link.provider_account_key=tx.provider_account_key and link.provider_customer_reference=tx.provider_customer_reference;
  if resolved_customer_id is null then return jsonb_build_object('extended',false,'reason','provider_customer_identity_unlinked'); end if;
  select array_agg(distinct membership_row.id order by membership_row.id) into candidate_ids
    from public.club_legacy_membership_review review
    join public.club_member_import_rows import_row on import_row.id=review.import_row_id and import_row.organisation_id=review.organisation_id
    join public.club_memberships membership_row on membership_row.id=import_row.imported_membership_id and membership_row.organisation_id=import_row.organisation_id
    join public.club_products product_row on product_row.id=membership_row.product_id and product_row.organisation_id=membership_row.organisation_id
   where review.organisation_id=tx.organisation_id and review.review_state='reviewed'
     and review.person_identity_state='verified' and review.billing_evidence_state='verified'
     and review.verified_recurring_amount_minor=tx.amount_minor
     and review.billing_interval in ('weekly','fortnightly','monthly','quarterly','annual')
     and product_row.kind='membership' and product_row.billing='recurring' and not product_row.is_lifetime
     and membership_row.status in ('active','expired') and membership_row.ended_at is null and membership_row.end_requested_at is null
     and (review.customer_id=resolved_customer_id or review.responsible_payer_customer_id=resolved_customer_id
       or exists(select 1 from public.club_membership_shared_contracts shared where shared.membership_id=membership_row.id
         and shared.organisation_id=tx.organisation_id and shared.responsible_payer_customer_id=resolved_customer_id))
     and (exists(select 1 from public.club_membership_holders holder where holder.membership_id=membership_row.id
         and holder.organisation_id=tx.organisation_id and (holder.customer_id=resolved_customer_id
           or ( (select c.user_id from public.club_customers c where c.id=resolved_customer_id and c.organisation_id=tx.organisation_id) is not null
             and holder.user_id=(select c.user_id from public.club_customers c where c.id=resolved_customer_id and c.organisation_id=tx.organisation_id))))
       or exists(select 1 from public.club_membership_shared_contracts shared where shared.membership_id=membership_row.id
         and shared.organisation_id=tx.organisation_id and shared.responsible_payer_customer_id=resolved_customer_id));
  if coalesce(cardinality(candidate_ids),0)<>1 then
    insert into public.club_membership_legacy_payment_coverage_review(
      organisation_id,provider_transaction_id,reason_code,candidate_membership_ids,provider_evidence,review_state,last_checked_at)
    values(tx.organisation_id,tx.id,case when coalesce(cardinality(candidate_ids),0)=0 then 'no_verified_membership_match' else 'multiple_memberships_need_manager_match' end,
      coalesce(candidate_ids,'{}'::uuid[]),jsonb_build_object('provider_event_key',event_row.provider_event_key,
        'provider_subscription_reference',tx.provider_subscription_reference,'charge_date',tx.charge_date,
        'amount_minor',tx.amount_minor,'currency',tx.currency),'open',now())
    on conflict(organisation_id,provider_transaction_id) do update set reason_code=excluded.reason_code,
      candidate_membership_ids=excluded.candidate_membership_ids,provider_evidence=excluded.provider_evidence,last_checked_at=now();
    return jsonb_build_object('extended',false,'reason',case when coalesce(cardinality(candidate_ids),0)=0
      then 'no_verified_membership_match' else 'multiple_memberships_need_manager_match' end,
      'candidate_membership_ids',coalesce(to_jsonb(candidate_ids),'[]'::jsonb));
  end if;
  select review.* into review_row from public.club_legacy_membership_review review
    join public.club_member_import_rows import_row on import_row.id=review.import_row_id and import_row.organisation_id=review.organisation_id
   where review.organisation_id=tx.organisation_id and import_row.imported_membership_id=candidate_ids[1]
     and review.review_state='reviewed' and review.person_identity_state='verified' and review.billing_evidence_state='verified'
     and review.verified_recurring_amount_minor=tx.amount_minor
   order by review.reviewed_at desc limit 1;
  coverage_start:=(tx.charge_date::timestamp at time zone 'UTC')+interval '12 hours';
  coverage_end:=public.club_next_membership_billing_due(coverage_start,review_row.billing_interval);
  if review_row.reviewed_by is null or coverage_end is null then
    return jsonb_build_object('extended',false,'reason','verified_contract_period_unavailable');
  end if;
  begin
    allocation_result:=public.club_allocate_verified_legacy_membership_payment(review_row.reviewed_by,tx.organisation_id,tx.id,candidate_ids[1],
      coverage_start,coverage_end,jsonb_build_object('provider_transaction_reference',tx.provider_transaction_reference,
        'provider_customer_reference',tx.provider_customer_reference,'provider_subscription_reference',tx.provider_subscription_reference,
        'mandate_reference',tx.provider_mandate_reference,'amount_minor',tx.amount_minor::text,'currency',tx.currency),'Signed GoCardless payment webhook and reviewed legacy membership evidence');
  exception when others then
    insert into public.club_membership_legacy_payment_coverage_review(
      organisation_id,provider_transaction_id,reason_code,candidate_membership_ids,provider_evidence,review_state,last_checked_at)
    values(tx.organisation_id,tx.id,'manager_review_required',candidate_ids,jsonb_build_object('provider_event_key',event_row.provider_event_key,
        'provider_subscription_reference',tx.provider_subscription_reference,'charge_date',tx.charge_date,
      'amount_minor',tx.amount_minor,'currency',tx.currency),'open',now())
    on conflict(organisation_id,provider_transaction_id) do update set reason_code=excluded.reason_code,
      candidate_membership_ids=excluded.candidate_membership_ids,provider_evidence=excluded.provider_evidence,last_checked_at=now();
    return jsonb_build_object('extended',false,'reason','manager_review_required');
  end;
  return allocation_result;
end;
$$;
alter function public.club_reconcile_gocardless_legacy_membership_webhook(text) owner to postgres;
revoke all on function public.club_reconcile_gocardless_legacy_membership_webhook(text) from public,anon,authenticated;
grant execute on function public.club_reconcile_gocardless_legacy_membership_webhook(text) to service_role;

create or replace function public.club_reconcile_stripe_legacy_membership_webhook(
  p_provider_event_key text,p_account_key text,p_invoice_reference text,p_subscription_reference text,
  p_customer_reference text,p_amount_minor integer,p_currency text,p_billing_reason text,
  p_coverage_start_at timestamptz,p_coverage_end_at timestamptz
) returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare tx public.club_provider_financial_transactions%rowtype; payment_count integer; result jsonb;
begin
  if auth.role() is distinct from 'service_role' or nullif(btrim(p_provider_event_key),'') is null
     or coalesce(p_account_key,'') not in ('madhouse_franchise','madhouse_products_services')
     or coalesce(p_invoice_reference,'') !~ '^in_[A-Za-z0-9]+$' or coalesce(p_subscription_reference,'') !~ '^sub_[A-Za-z0-9]+$'
     or coalesce(p_customer_reference,'') !~ '^cus_[A-Za-z0-9]+$' or p_amount_minor is null or p_amount_minor<=0
     or coalesce(upper(p_currency),'')<>'GBP' or p_billing_reason<>'subscription_cycle'
     or p_coverage_start_at is null or p_coverage_end_at is null or p_coverage_end_at<=p_coverage_start_at then
    raise exception 'Signed Stripe invoice coverage event is invalid' using errcode='22023';
  end if;
  select count(*) into payment_count from public.club_provider_financial_transactions payment
   where payment.organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid
     and payment.provider_type='stripe' and payment.provider_account_key=p_account_key
     and payment.event_kind='payment' and payment.provider_status='succeeded' and not coalesce(payment.r12_duplicate,false)
     and payment.invoice_reference=p_invoice_reference and payment.provider_customer_reference=p_customer_reference
     and payment.amount_minor=p_amount_minor and upper(payment.currency)=upper(p_currency);
  if payment_count<>1 then
    return jsonb_build_object('extended',false,'reason',case when payment_count=0 then 'payment_not_yet_imported_or_evidence_mismatch'
      else 'invoice_maps_to_multiple_financial_transactions' end);
  end if;
  select * into tx from public.club_provider_financial_transactions payment
   where payment.organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid
     and payment.provider_type='stripe' and payment.provider_account_key=p_account_key
     and payment.event_kind='payment' and payment.provider_status='succeeded' and not coalesce(payment.r12_duplicate,false)
     and payment.invoice_reference=p_invoice_reference and payment.provider_customer_reference=p_customer_reference
     and payment.amount_minor=p_amount_minor and upper(payment.currency)=upper(p_currency) for update;
  if tx.provider_subscription_reference is not null and tx.provider_subscription_reference<>p_subscription_reference then
    return jsonb_build_object('extended',false,'reason','invoice_subscription_mismatch');
  end if;
  result:=public.club_allocate_verified_legacy_membership_payment(null,'fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid,
    tx.id,null,p_coverage_start_at,p_coverage_end_at,jsonb_build_object(
      'provider_transaction_reference',tx.provider_transaction_reference,'provider_customer_reference',p_customer_reference,
      'invoice_reference',p_invoice_reference,'subscription_reference',p_subscription_reference,
      'billing_reason',p_billing_reason,'amount_minor',p_amount_minor::text,'currency',upper(p_currency)),
    'Signed verified provider webhook: Stripe invoice payment succeeded');
  return result;
end;
$$;
alter function public.club_reconcile_stripe_legacy_membership_webhook(text,text,text,text,text,integer,text,text,timestamptz,timestamptz) owner to postgres;
revoke all on function public.club_reconcile_stripe_legacy_membership_webhook(text,text,text,text,text,integer,text,text,timestamptz,timestamptz) from public,anon,authenticated;
grant execute on function public.club_reconcile_stripe_legacy_membership_webhook(text,text,text,text,text,integer,text,text,timestamptz,timestamptz) to service_role;

create or replace function public.club_reconcile_legacy_membership_payment_reversal()
returns trigger language plpgsql security definer set search_path=pg_catalog,public as $$
declare allocation_row public.club_membership_legacy_payment_allocations%rowtype;
  reverse_payment boolean:=false; restore_payment boolean:=false; restored_end timestamptz;
  grant_row jsonb; original public.club_provider_financial_transactions%rowtype;
  membership_row public.club_memberships%rowtype;
  refund_total bigint:=0;
begin
  if new.provider_type='gocardless' then
    select * into allocation_row from public.club_membership_legacy_payment_allocations
      where organisation_id=new.organisation_id and provider_transaction_id=new.id for update;
    reverse_payment:=new.provider_status in ('refunded','charged_back');
  elsif new.provider_type='stripe' and new.event_kind in ('refund','dispute') then
    select allocation.* into allocation_row
      from public.club_membership_legacy_payment_allocations allocation
      join public.club_provider_financial_transactions payment
        on payment.id=allocation.provider_transaction_id and payment.organisation_id=allocation.organisation_id
      where allocation.organisation_id=new.organisation_id and payment.provider_type='stripe'
        and payment.provider_account_key=new.provider_account_key
        and (new.charge_reference=payment.charge_reference
          or new.payment_intent_reference=payment.payment_intent_reference
          or new.invoice_reference=payment.invoice_reference)
      order by allocation.allocated_at desc limit 1 for update of allocation;
    if allocation_row.id is not null then
      select * into original from public.club_provider_financial_transactions where id=allocation_row.provider_transaction_id;
      reverse_payment:=(new.event_kind='refund' and new.amount_minor>=original.amount_minor)
        or (new.event_kind='dispute' and lower(new.provider_status)='lost');
      if new.event_kind='refund' then
        select coalesce(sum(refund.amount_minor),0) into refund_total
          from public.club_provider_financial_transactions refund
         where refund.organisation_id=original.organisation_id and refund.provider_type='stripe'
           and refund.provider_account_key=original.provider_account_key and refund.event_kind='refund'
           and refund.provider_status='succeeded'
           and (refund.charge_reference=original.charge_reference
             or refund.payment_intent_reference=original.payment_intent_reference
             or refund.invoice_reference=original.invoice_reference);
        reverse_payment:=refund_total>=original.amount_minor;
      end if;
      restore_payment:=new.event_kind='dispute' and lower(new.provider_status)='won'
        and allocation_row.reversed_at is not null and allocation_row.reversal_reason='provider_dispute_lost';
    end if;
  else
    return new;
  end if;
  if allocation_row.id is null then return new; end if;
  if reverse_payment and allocation_row.reversed_at is null then
    update public.club_membership_legacy_payment_allocations set reversed_at=now(),
      reversal_reason=case when new.event_kind='dispute' then 'provider_dispute_lost' else 'provider_payment_reversed' end
      where id=allocation_row.id;
    select * into membership_row from public.club_memberships membership
      where membership.id=allocation_row.membership_id and membership.organisation_id=allocation_row.organisation_id for update;
    if found and membership_row.ends_at is not distinct from allocation_row.ends_at_after then
      select greatest(coalesce(allocation_row.ends_at_before,membership_row.starts_at),
          coalesce(max(other.ends_at_after),allocation_row.ends_at_before,membership_row.starts_at))
        into restored_end from public.club_membership_legacy_payment_allocations other
       where other.organisation_id=allocation_row.organisation_id and other.membership_id=allocation_row.membership_id
         and other.id<>allocation_row.id and other.reversed_at is null;
      update public.club_memberships set ends_at=restored_end,
        status=case when restored_end<=now() and status='active' then 'expired' else status end,updated_at=now()
       where id=membership_row.id and organisation_id=membership_row.organisation_id
         and ends_at is not distinct from allocation_row.ends_at_after;
      for grant_row in select value from jsonb_array_elements(allocation_row.entitlement_snapshot) loop
        update public.club_entitlement_grants set ends_at=nullif(grant_row->>'ends_at','')::timestamptz
         where id=(grant_row->>'grant_id')::uuid and organisation_id=allocation_row.organisation_id
           and membership_id=allocation_row.membership_id and ends_at is not distinct from allocation_row.ends_at_after;
      end loop;
      update public.club_membership_shared_contracts set paid_through_date=allocation_row.shared_paid_through_before,updated_at=now()
       where membership_id=allocation_row.membership_id and organisation_id=allocation_row.organisation_id
         and paid_through_date is not distinct from allocation_row.shared_paid_through_after;
      insert into public.club_membership_legacy_payment_coverage_audit(
        organisation_id,provider_transaction_id,membership_id,action,reason,metadata)
      values(allocation_row.organisation_id,allocation_row.provider_transaction_id,allocation_row.membership_id,'reversed',
        'Provider refund or lost dispute',jsonb_build_object('provider_event_id',new.id,'event_kind',new.event_kind,
          'provider_status',new.provider_status));
    end if;
  elsif restore_payment then
    update public.club_membership_legacy_payment_allocations set reversed_at=null,reversal_reason=null where id=allocation_row.id;
    update public.club_memberships set ends_at=greatest(coalesce(ends_at,starts_at),allocation_row.ends_at_after),
      status=case when status='expired' and allocation_row.ends_at_after>now() then 'active' else status end,updated_at=now()
     where id=allocation_row.membership_id and organisation_id=allocation_row.organisation_id
       and ended_at is null and end_requested_at is null and status in ('active','expired');
    update public.club_entitlement_grants set ends_at=allocation_row.ends_at_after
     where membership_id=allocation_row.membership_id and organisation_id=allocation_row.organisation_id
       and ends_at is distinct from allocation_row.ends_at_after;
    update public.club_membership_shared_contracts set paid_through_date=greatest(coalesce(paid_through_date,allocation_row.shared_paid_through_after),allocation_row.shared_paid_through_after),updated_at=now()
     where membership_id=allocation_row.membership_id and organisation_id=allocation_row.organisation_id;
    insert into public.club_membership_legacy_payment_coverage_audit(
      organisation_id,provider_transaction_id,membership_id,action,reason,metadata)
    values(allocation_row.organisation_id,allocation_row.provider_transaction_id,allocation_row.membership_id,'restored',
      'Provider dispute was won',jsonb_build_object('provider_event_id',new.id,'event_kind',new.event_kind,
        'provider_status',new.provider_status));
  end if;
  return new;
end;
$$;
alter function public.club_reconcile_legacy_membership_payment_reversal() owner to postgres;
revoke all on function public.club_reconcile_legacy_membership_payment_reversal() from public,anon,authenticated,service_role;
drop trigger if exists club_reconcile_legacy_membership_payment_reversal on public.club_provider_financial_transactions;
create trigger club_reconcile_legacy_membership_payment_reversal
after insert or update of provider_status,event_kind,amount_minor,charge_reference,payment_intent_reference,invoice_reference
on public.club_provider_financial_transactions for each row
execute function public.club_reconcile_legacy_membership_payment_reversal();

do $postflight$
begin
  if not has_function_privilege('service_role','public.club_allocate_verified_legacy_membership_payment(uuid,uuid,uuid,uuid,timestamptz,timestamptz,jsonb,text)','execute')
     or has_function_privilege('authenticated','public.club_allocate_verified_legacy_membership_payment(uuid,uuid,uuid,uuid,timestamptz,timestamptz,jsonb,text)','execute')
     or not has_function_privilege('service_role','public.club_reconcile_gocardless_legacy_membership_webhook(text)','execute')
     or has_function_privilege('authenticated','public.club_reconcile_gocardless_legacy_membership_webhook(text)','execute')
     or not has_function_privilege('service_role','public.club_reconcile_stripe_legacy_membership_webhook(text,text,text,text,text,integer,text,text,timestamptz,timestamptz)','execute')
     or has_function_privilege('authenticated','public.club_reconcile_stripe_legacy_membership_webhook(text,text,text,text,text,integer,text,text,timestamptz,timestamptz)','execute')
     or has_table_privilege('authenticated','public.club_membership_legacy_payment_allocations','select') then
    raise exception 'Legacy payment allocation access boundary is too broad';
  end if;
  if not exists(select 1 from pg_trigger where tgrelid='public.club_provider_financial_transactions'::regclass
      and tgname='club_reconcile_legacy_membership_payment_reversal' and not tgisinternal and tgenabled<>'D') then
    raise exception 'Legacy payment refund and dispute reconciliation trigger is missing';
  end if;
  if has_table_privilege('authenticated','public.club_membership_legacy_payment_coverage_review','select')
     or has_table_privilege('authenticated','public.club_membership_legacy_payment_coverage_audit','select')
     or not exists(select 1 from pg_trigger where tgrelid='public.club_membership_legacy_payment_coverage_audit'::regclass
       and tgname='club_legacy_coverage_audit_append_only' and not tgisinternal and tgenabled<>'D') then
    raise exception 'Legacy coverage review or audit access boundary failed';
  end if;
end;
$postflight$;
commit;
