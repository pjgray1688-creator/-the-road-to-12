# Madhouse Production migration delta from 3dfa186

Production application baseline: `3dfa186d283a9d47439d37e8824cb3c86ec74d5`.
Release candidate: `dad1385a2db33b03ae988c07bdf7bc6841689f71`.

## What changes in the database

The Git migration diff from the Production baseline contains exactly two new migration files. The older finance migrations are not part of this delta. GoCardless charge-date reporting, Stripe duplicate recognition, cash-history reporting, the Active Sports cycle schema, and existing two-recipient acceptance are baseline dependencies. The preflight verifies those ledger checksums and key installed functions; a missing or mismatched baseline item is a hard stop. Do not replay or register a baseline migration from this release procedure.

| Order | Delta migration | Dependency | SHA-256 |
|---:|---|---|---|
| 1 | `supabase/migrations/2026-12-17-madhouse-active-sports-exception-acknowledgement.sql` | Existing Active Sports cycle exception schema | `28f787941f5d1bc091092fe64d1e9cba90e905a12a7464183e2408b769019595` |
| 2 | `supabase/migrations/2026-12-18-production-madhouse-day-pass-acceptance.sql` | Existing joining, Stripe fulfilment and two-recipient acceptance migrations; whitespace-tolerant unique guards; installed restricted credential helper plus mutation trigger verified; synthetic customer marked before holder triggers and membership before entitlement allocation | `2cfa04e9abc9e9fc261c058dec2b5c1c714553056ec55e13df4f6f4356726ca4` |

## Production SQL order

1. Run `2026-12-14-madhouse-final-production-preflight.sql` read-only. Require the three Finance baseline rows and all other `BASELINE_VERIFY` rows to report `BASELINE_VERIFIED`. Stop on any baseline missing/checksum conflict or missing prerequisite. Only the two `DELTA_CANDIDATE` rows can report an applyable `NOT_REGISTERED_APPLY_ONLY_AFTER_REVIEW`.
2. The Active Sports acknowledgement body has already succeeded in Production; do not rerun or alter it, even if the later ledger row is not present yet. Apply only the Day Pass acceptance migration if its exact checksum is not registered. Stop on a checksum conflict. Do not run older finance classification/date migrations, migration imports, or any already-applied migration.
3. Run `2026-12-14-madhouse-final-production-postflight.sql`; require all checks to pass.
4. Run `2026-12-14-madhouse-final-production-ledger-registration.sql` once. It registers only the two delta migrations after rechecking the baseline and postflight state.

Applying the Day Pass migration creates its control row disabled. It does not open public joining, the existing-member invitation window, invitation campaigns, collections or doors. The `testing3@r12.live` window is a separate two-hour operator action after the application is deployed. The £5 checkout uses the existing live Madhouse Franchise Stripe account and is a real one-off charge; do not start it before Peter approves that exact charge.
