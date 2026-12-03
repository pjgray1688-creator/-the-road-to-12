# Madhouse Finance provider reporting contract

Stripe ingestion remains owned by the Stripe workstream. Finance reads the
shared `club_provider_financial_transactions` ledger and must not treat a
merchant account as a revenue category.

## Fields Finance needs

Keep the existing identity and reconciliation columns, including
`organisation_id`, `provider_type`, account key, transaction reference,
provider status, amount/currency, event timestamps, and trusted membership or
customer links. Preserve the unique provider/account/reference identity so
re-imports update one financial transaction rather than creating another.

For a complete report, the Stripe importer must supply or expose:

- A stable provider payment reference that can be compared with the existing
  R12 payment `external_reference` for deduplication.
- A trusted source classification independent of the merchant account:
  recurring membership, joining fee, day/week pass, commerce order, class/PT
  service, Glow Zone, or unclassified. Derive it from the verified R12 source
  record; never infer it from the Stripe account.
- Captured customer amount and currency plus an event time. Exclude failed,
  cancelled and still-pending attempts from receipts.
- Refund/reversal amounts and references, linked to the original charge, with
  partial and full reversals represented once.
- Processor fees as separate amounts, with currency and event/reference.
- Provider payout batches and their constituent charge/refund references,
  gross, fees and net payout. A provider payout is not bank settlement.
- A settlement state/reference only when supplied by verified bank evidence;
  otherwise leave bank settlement unknown.

When these fields are absent, Finance labels the relevant total incomplete and
keeps the event visible for reconciliation. Do not introduce a parallel
provider ledger or make the merchant-account route the category key.

## Deduplication rule

Before adding a provider event to an R12 commerce or membership total, match
its stable provider reference to the source payment. If the source payment is
already represented, retain the provider row for reconciliation but exclude it
from additive revenue totals. Unmatched events remain visible and are included
only in a separately labelled provider-reported figure until their source is
verified.
