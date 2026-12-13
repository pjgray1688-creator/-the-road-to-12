# Madhouse integrated release manifest

> Historical/superseded Production list. The single current authority for the consolidated candidate is [2026-12-13-consolidated-production-release-manifest.md](2026-12-13-consolidated-production-release-manifest.md) with its read-only comparison query. Do not run this overlapping list.

Only the following four SQL migrations are new for this release. Apply them in this order after verifying the pre-existing dependencies below. Do not replay the historical baseline list in `2026-11-22-madhouse-launch-migrations.txt`.

| Order | New migration | SHA-256 | Dependency / purpose |
|---:|---|---|---|
| 1 | `supabase/migrations/2026-12-02-club-customer-orders-workflow.sql` | `4bea8a9e9bf832534bd9a2b3952ad858e578294748c971c3bad6735ec3454a89` | Customer order and stock/supplier workflow; depends on the existing Club commerce, supplier cycles, and staff capability schema. |
| 2 | `supabase/migrations/2026-12-02-gocardless-financial-import-read-grants.sql` | `9eb233559cad73772c93829c100a8525d3657236dbb5729e0b1f87ca33895141` | Exactly three SELECT grants needed by the existing GoCardless import; no additional table privileges. |
| 3 | `supabase/migrations/2027-03-03-stripe-provider-financial-history.sql` | `c3f91aa27203e075c7c65472faacb1b7cbdcadbf53bf597e2625aac000bd2139` | Requires the existing `2027-02-28-gocardless-financial-reconciliation-workflow.sql` ledger, `2027-03-02-gocardless-provider-customer-identity-links.sql` table/trigger, Stripe merchant routing, membership join, and commerce event schema. It extends the shared provider checks and identity trigger to Stripe while retaining GoCardless. |
| 4 | `supabase/migrations/2027-03-04-stripe-financial-history-deduplication-safety.sql` | `31bfc710e04a734073bbd4fab9be28d8a00d1b84394796bb97a946371c74e3b7` | Depends on migration 3; requires successful payment evidence, and existing refund/dispute event evidence, before suppressing Stripe entries represented in R12 commerce. |

The named dependencies are existing baseline migrations, not part of this release manifest. Confirm their exact checksums are already in `public.r12_schema_migrations` before applying this release. The customer-orders and GoCardless grant migrations are independent of each other; they precede Stripe here for a single deterministic release sequence.

## Postflight and ledger registration

After migration 1, run `2026-12-02-club-customer-orders-postflight.sql`, then `2026-12-02-club-customer-orders-ledger-registration.sql`.

After migration 2, run `2026-12-02-gocardless-financial-import-read-grants-postflight.sql`, then `2026-12-02-gocardless-financial-import-read-grants-ledger-registration.sql`.

After migrations 3 and 4, run `supabase/diagnostics/2027-03-03-stripe-financial-history-postflight.sql`, then `supabase/deployment/2027-03-03-stripe-financial-history-ledger-registration.sql`.

For a reviewed deployment, set `R12_MIGRATION_MANIFEST=supabase/deployment/2026-12-02-madhouse-integrated-release-migrations.txt` when invoking `scripts/apply-madhouse-schema.sh`. The broad 2026-11-22 historical launch list intentionally excludes these release migrations so a normal historical reconciliation cannot replay them. Do not run the release script or any registration SQL against Production as part of this integration task.

## Review notes

- The Stripe ledger migration was kept byte-for-byte at its required checksum. Its follow-up scopes duplicate-payment detection to paid attempts, confirmed and unreversed membership checkout, and paid commerce events. It suppresses refund rows only when recorded R12 refunded totals cover the imported amount, and dispute rows only when a corresponding R12 dispute event exists. It also repairs any historical `r12_duplicate` flags created by the old attempt-exists check when no successful R12 payment is present.
- Stripe fees remain attributes of the imported provider transaction (`fee_minor` and `net_minor`); they are not separate payment events. Reporting must use either gross commerce amounts or provider net settlement amounts for a given reconciliation total, not add those totals together.
- GoCardless transaction rows, customer identity links, matching paths, and collection controls remain on the baseline branch commits and are extended by the Stripe migration without changing the GoCardless provider-specific account keys or customer-reference rules.
