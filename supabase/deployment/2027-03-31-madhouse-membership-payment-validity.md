# Madhouse membership payment validity and legacy allocation

Release branch: `release/madhouse-consolidated-production-2026-12-21`
Integrated Production baseline: `13de8daaddbc8d4250522b4f6d75c591676b6e46`

## Migration sequence

1. Run `2027-03-31-madhouse-payment-coverage-ledger-preflight.sql` read-only in the Production SQL Editor. Confirm March 29 is ledger-verified at `f5f9a4cca57eb102acd42e6029c754c4c08228ff0ef3c3bea297f33aa4d5afbd`. Stop on any checksum mismatch.
2. If March 30 is absent, apply `2027-03-30-production-madhouse-settled-payment-coverage-replay.sql`, then run `2027-03-30-membership-coverage-replay-registration.sql`. Its expected SHA-256 remains `e3b4341fd84c4e129d5920303a121825b0548d57c8fa3024b0a3b1e772d5f97a`. Skip its body if the exact checksum is already registered; stop on mismatch.
3. Apply `2026-12-20-madhouse-club-operations-dashboard-and-credential-view.sql` only if absent from the ledger at the exact checksum; then run its guarded ledger registration.
4. If March 31 is absent, apply `2027-03-31-madhouse-legacy-payment-coverage-allocation.sql`, SHA-256 `3cbfa365daab76593cc0b9f8006eab848a9dcae55474b0ed7f51bf64ccab7a42`, then run `2027-03-31-madhouse-legacy-payment-coverage-registration.sql`. Skip if exact checksum is already registered; stop on mismatch.
5. If April 1 is absent, apply `2027-04-01-madhouse-manual-membership-payment-allocations.sql`, SHA-256 `9e0e450968130f35839b6cf03e8fbde1bd3880b4fd9eee69fe9973540a51ff26`, run `2027-04-01-madhouse-manual-membership-payment-postflight.sql`, then `2027-04-01-madhouse-manual-membership-payment-registration.sql`. Skip if exact checksum is already registered; stop on mismatch.
6. Deploy the application release after Peter has completed the approved SQL steps and postflights.

The March 29 migration is known from prior confirmed Production verification as applied and registered. This workspace cannot query the live ledger, so the read-only preflight remains the authority for the other entries. Do not replay March 29.

## Behaviour

- Settled R12-managed Stripe and GoCardless membership obligations continue through the March 29/30 coverage trigger and actor-safe system reconciliation ledger. The normal signed provider webhook path invokes that existing logic.
- Legacy Stripe recurring history on both the Franchise and Products & Services accounts is eligible only when a Charge maps to one paid `subscription_cycle` invoice with exact customer, amount, currency and period. A matching manager-reviewed historical contract and account-scoped, manager-verified provider customer identity are also required.
- Legacy GoCardless history is eligible only when a payment is `paid_out`, exact account, customer, mandate and subscription references agree, the scheduled charge date is present, and manager-reviewed identity, cadence and amount evidence agree. The signed GoCardless webhook path updates only an already-imported exact payment and uses the same allocation RPC. If that payment has not yet been imported, the existing idempotent history import supplies it later.
- One payment period can be allocated once. Membership end dates only move forward; all existing membership entitlement grants and shared-contract paid-through dates are refreshed. Household members are covered through their existing membership holders. No entitlement, holder, payment arrangement, subscription, mandate or charge is created.
- Refund and chargeback changes are keyed to the exact provider transaction. Full refunds, charged-back GoCardless payments and lost Stripe disputes reverse an allocation only if its resulting membership date is still current. Multiple Stripe partial refunds are summed. A won dispute restores coverage. Later/manual membership corrections are not overwritten.
- Ambiguous identity or multiple membership matches are held in a manager review queue. Club managers can review server-returned candidate memberships and explicitly select a membership; the RPC rechecks current provider evidence and all historical contract safeguards before writing. Unmatched customer identity, one-off, pass, shop, failed, duplicate, lifetime, cancellation-requested and insufficient-amount records do not extend validity.
- Authorised owners and gym admins can record already-received cash, bank transfer or external card payments against an existing active or expired individual membership. Each receipt stores its actual date and amount once; allocations to separate memberships share that receipt and cannot exceed its gross amount. The selected paid period must continue from the existing expiry boundary, so late payment does not reset a monthly cycle to the date staff enter it.
- Profile payment entry updates membership dates, status and entitlement grants in one database transaction, records the actor and evidence, and refreshes the profile. Staff can edit and view payment history for each membership, including expired memberships. Existing external Club Manager collection arrangements are preserved and never started, cancelled or altered.

## Scope limits

No payment, refund, mandate, subscription, or collection is initiated or changed. Club Manager remains the external collection owner. No email, membership eligibility gate, or physical door is changed.

The installed live Production schema/ledger and a disposable PostgreSQL server are not available to this workspace. Apply only after the read-only Production ledger check. One existing automated test requires disposable PostgreSQL and is skipped where no local server is installed.
