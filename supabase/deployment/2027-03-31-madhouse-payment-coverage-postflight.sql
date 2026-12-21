-- Postflight after the relevant migration and matching ledger registration.
-- Read-only. Results separate established legacy allocations from open ambiguity.
select
  count(*) filter(where allocation.reversed_at is null) as active_coverage_allocations,
  count(*) filter(where allocation.reversed_at is not null) as reversed_allocations,
  count(distinct allocation.membership_id) filter(where allocation.reversed_at is null) as memberships_with_allocated_coverage
from public.club_membership_legacy_payment_allocations allocation
where allocation.organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid;

select review.reason_code,review.review_state,count(*) as payment_count,
       coalesce(sum(tx.amount_minor),0) as payment_amount_minor,
       array_agg(tx.provider_type||':'||tx.provider_account_key||':'||tx.provider_transaction_reference order by tx.provider_type,tx.provider_account_key,tx.provider_transaction_reference) as payment_references
from public.club_membership_legacy_payment_coverage_review review
join public.club_provider_financial_transactions tx on tx.id=review.provider_transaction_id
where review.organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid
group by review.reason_code,review.review_state
order by review.review_state,review.reason_code;

select tx.provider_type,tx.provider_account_key,tx.provider_status,tx.event_kind,
       tx.provider_transaction_reference,tx.provider_customer_reference,tx.amount_minor,tx.currency,
       tx.charge_date,tx.invoice_reference,tx.payment_intent_reference,tx.provider_subscription_reference,
       tx.r12_duplicate,
       case when allocation.id is not null then 'ALLOCATED'
            when review.id is not null then review.reason_code
            else 'NO_REVIEWED_COVERAGE_ALLOCATION' end as coverage_result
from public.club_provider_financial_transactions tx
left join public.club_membership_legacy_payment_allocations allocation
  on allocation.organisation_id=tx.organisation_id and allocation.provider_transaction_id=tx.id
left join public.club_membership_legacy_payment_coverage_review review
  on review.organisation_id=tx.organisation_id and review.provider_transaction_id=tx.id
where tx.organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid
  and ((tx.provider_type='gocardless' and tx.provider_status='paid_out')
    or (tx.provider_type='stripe' and tx.event_kind='payment' and tx.provider_status='succeeded'))
  and allocation.id is null
order by tx.provider_type,tx.provider_account_key,tx.provider_created_at desc nulls last;

