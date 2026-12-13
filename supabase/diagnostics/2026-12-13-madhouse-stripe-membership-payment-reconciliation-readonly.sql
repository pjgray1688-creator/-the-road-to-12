-- Read-only evidence review for historical Madhouse Stripe membership renewals.
-- This query proposes candidates only. It does not update membership dates,
-- create arrangements, allocate money, or change collection ownership.
-- Run after both Stripe customer directories have been linked and imports are current.
with params as (
  select 'fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid as organisation_id,
         timestamptz '2026-11-01 00:00:00+00' as from_at
), stripe_rows as (
  select t.*
  from public.club_provider_financial_transactions t
  join params p on p.organisation_id=t.organisation_id
  where t.provider_type='stripe'
    and t.provider_account_key in ('madhouse_franchise','madhouse_products_services')
    and t.provider_created_at >= p.from_at
), payment_intents as (
  select provider_account_key, payment_intent_reference,
         count(*) filter (where event_kind='payment' and provider_status='succeeded' and not r12_duplicate) as successful_rows,
         sum(amount_minor) filter (where event_kind='refund' and provider_status in ('succeeded','paid')) as refund_minor,
         count(*) filter (where event_kind='dispute') as dispute_rows
  from stripe_rows
  where payment_intent_reference is not null
  group by provider_account_key,payment_intent_reference
), payments as (
  select t.*, coalesce(pi.successful_rows,0) as successful_rows_for_intent,
         greatest(coalesce(pi.refund_minor,0),
           case when coalesce(t.provider_metadata->>'refunded_minor','') ~ '^[0-9]+$'
             then (t.provider_metadata->>'refunded_minor')::integer else 0 end) as related_refund_minor,
         coalesce(pi.dispute_rows,0) as related_dispute_rows,
         coalesce(t.provider_metadata->>'disputed','false')='true' as charge_disputed_flag,
         exists (
           select 1 from public.club_membership_join_requests j
           where j.organisation_id=t.organisation_id
             and j.stripe_merchant_entity=t.provider_account_key
             and j.stripe_payment_intent_id=t.payment_intent_reference
         ) as linked_to_join_request
  from stripe_rows t
  left join payment_intents pi on pi.provider_account_key=t.provider_account_key
    and pi.payment_intent_reference=t.payment_intent_reference
  where t.event_kind in ('payment','failed_attempt')
), candidates as (
  select p.id as transaction_id, p.provider_account_key, p.provider_transaction_reference,
         p.payment_intent_reference, p.invoice_reference, p.provider_customer_reference,
         p.customer_id, p.provider_status, p.amount_minor, p.gross_minor, p.currency,
         p.provider_created_at, p.reconciliation_state, p.r12_duplicate,
         p.successful_rows_for_intent, p.related_refund_minor, p.related_dispute_rows,
         p.charge_disputed_flag, p.linked_to_join_request,
         m.id as membership_id, m.status as membership_status, m.starts_at, m.ends_at,
         r.billing_interval, r.verified_recurring_amount_minor, r.person_identity_state,
         r.billing_evidence_state, r.review_state, r.responsible_payer_customer_id,
         prod.name as historical_membership_name,
         count(m.id) over (partition by p.id) as candidate_membership_count,
         case
           when p.provider_status <> 'succeeded' then 'exclude: provider payment is not succeeded'
           when p.r12_duplicate then 'exclude: provider row is marked duplicate'
           when p.customer_id is null then 'exclude: Stripe customer is not linked to a verified R12 customer'
           when p.invoice_reference is null then 'exclude: no invoice reference to support recurring-payment purpose'
           when p.successful_rows_for_intent <> 1 then 'exclude: PaymentIntent has zero or multiple successful ledger rows'
           when p.related_refund_minor > 0 then 'exclude: a refund is recorded for this PaymentIntent'
           when p.related_dispute_rows > 0 or p.charge_disputed_flag then 'exclude: a dispute is recorded or flagged for this PaymentIntent'
           when p.linked_to_join_request then 'exclude: PaymentIntent belongs to an R12 joining purchase'
           when p.membership_id is not null then 'exclude: transaction is already linked to a membership'
           when m.id is null then 'exclude: no expired imported membership has reviewed monthly billing evidence for this payer'
           when r.person_identity_state <> 'verified' or r.billing_evidence_state <> 'verified' or r.review_state <> 'reviewed'
             then 'exclude: identity, billing evidence, or review is not verified'
           when r.billing_interval <> 'monthly' then 'exclude: historical billing interval is not monthly'
           when r.verified_recurring_amount_minor is null or coalesce(p.gross_minor,p.amount_minor) <> r.verified_recurring_amount_minor
             then 'exclude: successful payment does not equal the historical agreed monthly amount'
           when coalesce(p.currency,'') <> 'GBP' then 'exclude: payment currency is not GBP'
           when m.status <> 'active' or m.ends_at is null or m.ends_at > p.provider_created_at
             then 'exclude: imported membership was not expired on the payment date'
           when count(m.id) over (partition by p.id) <> 1 then 'exclude: payment maps to multiple possible memberships'
           else 'candidate: reviewed monthly amount, invoice, payer and expired membership agree; manual approval required'
         end as reconciliation_result,
         case when p.provider_created_at is not null then (p.provider_created_at at time zone 'Europe/London')::date end as proposed_coverage_start,
         case when p.provider_created_at is not null
              then ((p.provider_created_at at time zone 'Europe/London')::date + interval '1 month')::date end as proposed_coverage_end
  from payments p
  left join lateral (
    select rev.*, imp.imported_membership_id
    from public.club_legacy_membership_review rev
    join public.club_member_import_rows imp
      on imp.id=rev.import_row_id and imp.organisation_id=rev.organisation_id
    where rev.organisation_id=p.organisation_id
      and (rev.customer_id=p.customer_id or rev.responsible_payer_customer_id=p.customer_id)
  ) r on true
  left join public.club_memberships m on m.id=r.imported_membership_id
    and m.organisation_id=p.organisation_id
  left join public.club_products prod on prod.id=coalesce(r.canonical_product_id,m.product_id)
    and prod.organisation_id=p.organisation_id
  where p.provider_account_key in ('madhouse_franchise','madhouse_products_services')
)
select provider_account_key as stripe_merchant,
       provider_transaction_reference, payment_intent_reference, invoice_reference,
       provider_customer_reference, customer_id, provider_status,
       amount_minor, gross_minor, currency, provider_created_at,
       reconciliation_state, r12_duplicate,
       membership_id, historical_membership_name, membership_status,
       billing_interval, verified_recurring_amount_minor,
       person_identity_state, billing_evidence_state, review_state,
       responsible_payer_customer_id, starts_at as current_membership_start,
       ends_at as current_membership_end, related_refund_minor, related_dispute_rows,
       charge_disputed_flag, successful_rows_for_intent, candidate_membership_count,
       proposed_coverage_start, proposed_coverage_end, reconciliation_result
from candidates
order by provider_created_at desc nulls last, provider_account_key, provider_transaction_reference;
