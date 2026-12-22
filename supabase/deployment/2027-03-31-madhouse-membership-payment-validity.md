# Madhouse membership payment validity and legacy allocation

Release branch: `release/madhouse-consolidated-production-2026-12-21`
Integrated Production baseline: `13de8daaddbc8d4250522b4f6d75c591676b6e46`

## Migration sequence

1. Run `2027-04-02-madhouse-payment-production-schema-preflight.sql` and `2027-03-31-madhouse-payment-coverage-ledger-preflight.sql` read-only. Confirm March 29 and December 20 exactly match their existing ledger entries. Confirm the 2027-03-30 helper MD5 is `1349b9bfdce3e61842d25c0df72156b4` and `club_memberships.updated_at` is absent.
2. Do not apply or register the published March 30 migration: its installed Production implementation is safely modified and its checksum does not match. Apply [`2027-04-02-madhouse-settled-payment-coverage-production-reconciliation.sql`](2027-04-02-madhouse-settled-payment-coverage-production-reconciliation.sql), which verifies and retains that helper, fixes the shared trigger’s payment/obligation row handling, and prevents retrospective cash receipts from rebasing an existing billing anchor. Run its read-only postflight, then register only this distinct reconciliation file using `2027-04-02-madhouse-settled-payment-coverage-reconciliation-registration.sql`.
3. If March 31 is absent, apply `2027-03-31-madhouse-legacy-payment-coverage-allocation.sql`, SHA-256 `8229b6fb3f90b14ed286844ec2656b28fe454c56133747bb653a3cfd13419f39`, then run its registration. It does not write `club_memberships.updated_at` in allocation or reversal paths.
4. If April 1 is absent, apply `2027-04-01-madhouse-manual-membership-payment-allocations.sql`, SHA-256 `df63322840bb8df42bd00734d899c6943931938da1e0591e922e7a5eda77c103`, run its postflight, then its registration. This migration also replaces the Finance membership-receipt query so manual receipts appear once with payment method and separate allocation detail.
5. Deploy the application release after Peter completes the approved SQL steps and postflights.

The March 29 and December 20 migrations were confirmed applied and registered. Production has the modified March 30 helper but no ledger entry for it. Do not replay March 30 or claim its published checksum. No `updated_at` column is required on `club_memberships`.

## Behaviour

- Settled R12-managed Stripe and GoCardless membership obligations continue through the March 29/30 coverage trigger and actor-safe system reconciliation ledger. The normal signed provider webhook path invokes that existing logic.
- Legacy Stripe recurring history on both the Franchise and Products & Services accounts is eligible only when a Charge maps to one paid `subscription_cycle` invoice with exact customer, amount, currency and period. A matching manager-reviewed historical contract and account-scoped, manager-verified provider customer identity are also required.
- Legacy GoCardless history is eligible only when a payment is `paid_out`, exact account, customer, mandate and subscription references agree, the scheduled charge date is present, and manager-reviewed identity, cadence and amount evidence agree. The signed GoCardless webhook path updates only an already-imported exact payment and uses the same allocation RPC. If that payment has not yet been imported, the existing idempotent history import supplies it later.
- One payment period can be allocated once. Membership end dates only move forward; all existing membership entitlement grants and shared-contract paid-through dates are refreshed. Household members are covered through their existing membership holders. No entitlement, holder, payment arrangement, subscription, mandate or charge is created.
- Refund and chargeback changes are keyed to the exact provider transaction. Full refunds, charged-back GoCardless payments and lost Stripe disputes reverse an allocation only if its resulting membership date is still current. Multiple Stripe partial refunds are summed. A won dispute restores coverage. Later/manual membership corrections are not overwritten.
- Ambiguous identity or multiple membership matches are held in a manager review queue. Club managers can review server-returned candidate memberships and explicitly select a membership; the RPC rechecks current provider evidence and all historical contract safeguards before writing. Unmatched customer identity, one-off, pass, shop, failed, duplicate, lifetime, cancellation-requested and insufficient-amount records do not extend validity.
- Authorised owners and gym admins can record already-received cash, bank transfer or external card payments against an existing active or expired membership. Each receipt stores its actual date and amount once; allocations to separate household memberships share that receipt and cannot exceed its gross amount. A payer must be the membership holder or the active recorded household payer, and the amount and period must match product, arrangement or household terms. A payment received early can cover the next period. A retrospective allocation is allowed only inside already-covered history and does not extend coverage twice.
- Manual receipts appear in Finance totals, membership income, payment-method totals, transaction history and CSV export. Receipt value is counted once; allocation details identify each membership. References matching successfully imported provider transactions are excluded from manual totals. Unverified coverage edits alone are not receipts or revenue.
- Profile payment entry updates membership dates, status and entitlement grants in one database transaction, records the actor and evidence, and refreshes the profile. Staff can edit and view payment history for each membership, including expired memberships. Existing external Club Manager collection arrangements are preserved and never started, cancelled or altered.

## Scope limits

No payment, refund, mandate, subscription, or collection is initiated or changed. Club Manager remains the external collection owner. No email, membership eligibility gate, or physical door is changed.

The workspace cannot connect to the live Production database and has no local PostgreSQL client. Peter must run the committed read-only Production schema/ledger preflight and report the outputs before SQL application. GitHub disposable PostgreSQL CI validates the migration definitions and recovery-state script.
