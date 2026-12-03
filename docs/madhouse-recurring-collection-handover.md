# Madhouse recurring collection handover

The existing provider worker remains disabled. The recurring-schedule import schema is staging only: it stores source fingerprints, row evidence, manager approval and handover evidence. It does not create billing arrangements, obligations, provider payments, mandates, or subscriptions. Emergency suspension blocks existing active provider arrangements and records an audit event.

## Request from Club Manager

Obtain one dated, authoritative export for both Rotherham and Carlton, plus written confirmation from the person responsible for scheduling. It must contain, per schedule:

- Stable schedule ID; Madhouse organisation and venue; member ID and payer ID; membership and product.
- Provider, exact merchant/creditor account, and existing account-specific mandate or payment-method reference.
- Amount in minor units, currency, cadence, last successful payment date and the next collection date verified by Club Manager.
- Every provider payment already created or awaiting submission, and every unpaid/outstanding obligation.
- Cancellation, suspension and freeze state and effective date.
- Evidence reference for collection authority and member consent, and the current scheduling owner.

Also request the exact date/time after which Club Manager will submit no further collections, how its already-submitted payments can be identified and monitored, and written confirmation of its final scheduled batch. Do not derive amount, authority, or next due date from transaction history or an active mandate.

## Before manager approval

1. Reconcile the export against both GoCardless accounts and each Stripe merchant account separately. Do not assume Stripe payment methods transfer between merchant accounts; require a documented supported migration or fresh member authorisation.
2. Resolve missing or conflicting identity, venue, merchant, amount, cadence, authority, consent and next-date evidence. Keep unresolved rows excluded.
3. Match provider payment IDs and Club Manager pending submissions to obligations. Exclude any already submitted or pending collection from R12 submission.
4. Verify freezes, cancellations, failed payments, retries, expiry and paid-through coverage. Do not change access from an unverified import row.
5. Review duplicate import fingerprints and per-schedule source IDs. A previously staged export must not be imported a second time.
6. Preview the first collection batch by member, amount, date, provider account and exclusion reason. Confirm the preview against the authoritative export with a second manager.

## Before activation

Require all of the following evidence in the handover record: current scheduling owner; approved fingerprint of the verified schedule; reconciled pending provider payments; written Club Manager cutoff; named authorised manager approval; tested emergency suspension; both provider accounts and merchant routing verified; GoCardless payer notification settings and Bacs advance notice policy confirmed for the planned submission date. The worker submits GoCardless payments in a ten-calendar-day window and sends the exact verified `charge_date`; provider date changes are flagged for review. Keep `R12_GOCARDLESS_COLLECTIONS_ENABLED=false` and `STRIPE_FRANCHISE_LIVE_ENABLED=false` until a separately approved activation window. Never submit a collection while Club Manager may still submit the same schedule.

After the first scheduled collection, reconcile the provider payment ID, merchant/account, member, amount, due/charge date, and resulting membership coverage against the approved row. Confirm failures, retry state, cancellations/freezes, and emergency suspension before expanding beyond the first controlled batch. R12 emergency suspension blocks further R12 submission; it cannot reverse a payment already accepted by a provider or stop an externally managed Stripe subscription. The emergency runbook must also pause/cancel those items in their provider account and reconcile their final status.

## Current external prerequisites

Club Manager has not yet supplied the authoritative export or confirmed its cutoff. Therefore schedule completeness, duplicate overlap, future due dates, consent, and first-collection reconciliation remain unverified. Neither provider activation nor live collection is ready. The verified GoCardless mandate inventory and imported transaction history are not a recurring schedule and must not be used as a substitute.
