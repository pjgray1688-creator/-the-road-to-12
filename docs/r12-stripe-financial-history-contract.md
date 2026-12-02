# Stripe historical finance data contract

Stripe imports use the existing `public.club_provider_financial_transactions` ledger. Each row is scoped by `organisation_id`, `provider_type='stripe'`, and the receiving merchant (`madhouse_franchise` or `madhouse_products_services`). A Stripe object ID is unique only within that merchant account. The account key must be retained in all reports and exports.

## Canonical events and deduplication

- A Charge is the canonical payment event. Its PaymentIntent and invoice IDs are reference fields; neither creates another payment row.
- A failed Charge is a failed attempt with zero gross. A failed PaymentIntent without a Charge is kept once by PaymentIntent ID. Retries do not create membership debt or recognised income.
- Refunds and disputes are separate events keyed by their Stripe object IDs. Gross reversal and available balance transaction fee/net values are retained.
- `club_payment_attempts`, `club_membership_join_requests`, and `club_stripe_commerce_events` remain authoritative for Stripe payments already represented in R12 commerce. Their matching PaymentIntent payment rows are skipped during import and counted as `deduplicated`; if the matching ledger row was imported earlier, `r12_duplicate` marks it for exclusion. Associated refunds and disputes remain provider events so Finance can reconcile them against R12 refund/dispute state.
- Invoice references are retained on payments, but invoices are not imported as amounts: doing so would count the same collection twice.

## Amounts and settlement

All amounts are integer minor units in the provider row's currency. `amount_minor` is the event face amount; `gross_minor` is positive for a captured successful charge, zero for an unsuccessful attempt, and negative for a refund or disputed amount. `fee_minor` and `net_minor` come from the associated Stripe balance transaction when available. `settlement_status`, `settlement_created_at`, `balance_transaction_reference`, and `payout_reference` preserve settlement evidence. Missing settlement data is null; it must not be inferred from gross.

`provider_status` is the latest observed Stripe state for that event ID. Re-import updates the same account-scoped row. `provider_metadata` contains safe provider classification fields only; it must not contain card data, secret values, or customer-sensitive payloads.

## Identity and allocation

`provider_customer_reference` is an account-specific Stripe `cus_...` reference. `customer_id` is assigned only by a manager-approved row in `club_provider_customer_identity_links`; matching a customer does not prove a membership or payer relationship. `membership_id` and `arrangement_id` remain null until a separately reviewed relationship is established. Finance should group by the provider event identity above, exclude rows where `r12_duplicate=true`, and separately report unmatched/ambiguous state; it must not treat payment retries as multiple scheduled debts.

The two known Stripe accounts are independent. A customer ID or PaymentIntent from one account must never be used to join a row from the other account.
