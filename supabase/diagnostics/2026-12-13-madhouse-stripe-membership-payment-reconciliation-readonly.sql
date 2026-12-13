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
), evidence_candidates as (
  select p.id as transaction_id, p.provider_account_key, p.provider_transaction_reference,
         p.payment_intent_reference, p.invoice_reference, p.provider_customer_reference,
         p.customer_id, p.provider_status, p.amount_minor, p.gross_minor, p.currency,
         p.provider_created_at, p.reconciliation_state, p.r12_duplicate,
         p.successful_rows_for_intent, p.related_refund_minor, p.related_dispute_rows,
         p.charge_disputed_flag, p.linked_to_join_request,
         m.id as membership_id, m.status as membership_status, m.starts_at, m.ends_at,
         r.billing_interval, r.verified_recurring_amount_minor, r.person_identity_state,
         r.billing_evidence_state, r.review_state, r.responsible_payer_customer_id,
         r.source_membership_reference,
         prod.name as historical_membership_name,
         case
           when nullif(btrim(p.invoice_reference),'') is not null then 'invoice reference plus verified historical monthly terms'
           when nullif(btrim(r.source_membership_reference),'') is not null
             and nullif(regexp_replace(lower(r.source_membership_reference),'[^[:alnum:]]','','g'),'') is not null and (
             position(regexp_replace(lower(r.source_membership_reference),'[^[:alnum:]]','','g') in
               regexp_replace(lower(coalesce(p.provider_metadata->>'stripe_description','')||' '||coalesce(p.provider_metadata->>'payment_intent_description','')),'[^[:alnum:]]','','g')) > 0
             or exists (
               select 1
               from (
                 select case when jsonb_typeof(p.provider_metadata->'stripe_metadata'->'charge')='object'
                   then p.provider_metadata->'stripe_metadata'->'charge' else '{}'::jsonb end as data
                 union all
                 select case when jsonb_typeof(p.provider_metadata->'stripe_metadata'->'payment_intent')='object'
                   then p.provider_metadata->'stripe_metadata'->'payment_intent' else '{}'::jsonb end as data
               ) metadata_docs
               cross join lateral jsonb_each_text(metadata_docs.data) metadata_item
               where lower(regexp_replace(metadata_item.key,'[^[:alnum:]]','','g')) in
                 ('membershipreference','legacymembershipreference','legacyreference','clubmanagerreference','clubmanagermemberid','memberid')
                 and regexp_replace(lower(metadata_item.value),'[^[:alnum:]]','','g')=
                   regexp_replace(lower(r.source_membership_reference),'[^[:alnum:]]','','g')
             )
           ) then 'verified legacy membership reference in Stripe description or metadata'
           when source_customer.display_name is not null
             and lower(coalesce(p.provider_metadata->>'stripe_description','')||' '||coalesce(p.provider_metadata->>'payment_intent_description',''))
               ~ '(^|[^[:alnum:]])(membership|monthly|member|clubmanager)([^[:alnum:]]|$)'
             and position(regexp_replace(lower(source_customer.display_name),'[^[:alnum:]]','','g') in
               regexp_replace(lower(coalesce(p.provider_metadata->>'stripe_description','')||' '||coalesce(p.provider_metadata->>'payment_intent_description','')),'[^[:alnum:]]','','g')) > 0
             then 'explicit membership description names the verified imported member'
           else null
         end as membership_purpose_evidence,
         count(m.id) over (partition by p.id) as candidate_membership_count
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
  left join public.club_customers source_customer on source_customer.id=r.customer_id
    and source_customer.organisation_id=p.organisation_id
  left join public.club_products prod on prod.id=coalesce(r.canonical_product_id,m.product_id)
    and prod.organisation_id=p.organisation_id
  where p.provider_account_key in ('madhouse_franchise','madhouse_products_services')
), candidates as (
  select e.*,
         case
           when e.provider_status is distinct from 'succeeded' then 'exclude: provider payment is not succeeded'
           when e.r12_duplicate then 'exclude: provider row is marked duplicate'
           when e.customer_id is null then 'exclude: Stripe customer is not linked to a verified R12 customer'
           when e.successful_rows_for_intent <> 1 then 'exclude: PaymentIntent has zero or multiple successful ledger rows'
           when e.related_refund_minor > 0 then 'exclude: a refund is recorded for this PaymentIntent'
           when e.related_dispute_rows > 0 or e.charge_disputed_flag then 'exclude: a dispute is recorded or flagged for this PaymentIntent'
           when e.linked_to_join_request then 'exclude: PaymentIntent belongs to an R12 joining purchase'
           when e.membership_id is not null then 'exclude: transaction is already linked to a membership'
           when e.membership_id is null then 'exclude: no expired imported membership has reviewed monthly billing evidence for this payer'
           when e.person_identity_state is distinct from 'verified' or e.billing_evidence_state is distinct from 'verified' or e.review_state is distinct from 'reviewed'
             then 'exclude: identity, billing evidence, or review is not verified'
           when e.billing_interval is distinct from 'monthly' then 'exclude: historical billing interval is not monthly'
           when e.membership_purpose_evidence is null then 'exclude: no invoice, matching verified legacy reference, or explicit member-specific membership description'
           when e.verified_recurring_amount_minor is null or coalesce(e.gross_minor,e.amount_minor) <> e.verified_recurring_amount_minor
             then 'exclude: successful payment does not equal the historical agreed monthly amount'
           when coalesce(e.currency,'') <> 'GBP' then 'exclude: payment currency is not GBP'
           when e.membership_status is distinct from 'active' or e.ends_at is null or e.provider_created_at is null or e.ends_at > e.provider_created_at
             then 'exclude: imported membership was not expired on the payment date'
           when e.candidate_membership_count <> 1 then 'exclude: payment maps to multiple possible memberships'
           else 'candidate: reviewed monthly amount, payer, membership-purpose evidence and expired membership agree; manual approval required'
         end as reconciliation_result,
         case when e.provider_created_at is not null then (e.provider_created_at at time zone 'Europe/London')::date end as proposed_coverage_start,
         case when e.provider_created_at is not null
              then ((e.provider_created_at at time zone 'Europe/London')::date + interval '1 month')::date end as proposed_coverage_end
  from evidence_candidates e
)
select provider_account_key as stripe_merchant,
       provider_transaction_reference, payment_intent_reference, invoice_reference,
       provider_customer_reference, customer_id, provider_status,
       amount_minor, gross_minor, currency, provider_created_at,
       reconciliation_state, r12_duplicate,
       membership_id, historical_membership_name, membership_status,
       billing_interval, verified_recurring_amount_minor,
       person_identity_state, billing_evidence_state, review_state,
       responsible_payer_customer_id, source_membership_reference, membership_purpose_evidence,
       starts_at as current_membership_start,
       ends_at as current_membership_end, related_refund_minor, related_dispute_rows,
       charge_disputed_flag, successful_rows_for_intent, candidate_membership_count,
       proposed_coverage_start, proposed_coverage_end, reconciliation_result
from candidates
order by provider_created_at desc nulls last, provider_account_key, provider_transaction_reference;
