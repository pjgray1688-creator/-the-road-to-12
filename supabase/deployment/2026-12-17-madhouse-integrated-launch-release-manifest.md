# Madhouse integrated launch release

Prepared from the Production baseline plus the published OTP branding correction, with the membership, health, pass and Balance feature commits integrated on a separate branch.

## Ordered forward migrations

Apply each file in Supabase SQL Editor in this order. Run the final ledger registration transaction only after all four migrations complete successfully. Do not run against Production or Launch Testing without separate approval.

| Order | Migration | SHA-256 |
|---|---|---|
| 1 | `supabase/migrations/2026-12-14-madhouse-pass-confirmation-venues.sql` | `90a43021edbbe8424cbb954ce9be7e3bc21cfd333ac03f87f0ce016ba33518c3` |
| 2 | `supabase/migrations/2026-12-14-madhouse-health-screening-documents.sql` | `cca31bcc2bf4588811c22596980670c17ebc1be0c32cf02157b84d563a909473` |
| 3 | `supabase/migrations/2026-12-15-madhouse-balance-card-split.sql` | `9b54b0aec0e070a6669ef2381a77b690eb4833c0bd76832e4003479f9ca3e6e3` |
| 4 | `supabase/migrations/2026-12-16-madhouse-repeat-passes-and-card-balance.sql` | `9be6e538e35ba10f56f48586be358cd6901f06c707a1a0dfbff76ea9d8ed046f` |
| 5 | `supabase/deployment/2026-12-17-madhouse-integrated-launch-ledger-registration.sql` | See file; registration is atomic and refuses a pre-existing name/checksum conflict. |

The registration transaction verifies the expected routines, venue/email source, RLS, service-role-only health operations, member/staff payment grants, repeat-pass safety assertions and synthetic-account payment guards before registering full-path migration names. Its postflight requires all four exact checksums.

## Runtime safeguards in this candidate

- Madhouse payment actions require environment and tenant to agree: Launch Testing allows only test mode for the isolated organisation; Production allows only the Production organisation, Production Vercel environment, live Stripe mode and the explicit merchant feature gate. Local environments cannot use live mode.
- Repeat-pass and Balance payment routines reject records marked `acceptance_test`; the checked record flag is read defensively through `to_jsonb` so the function does not depend on an optional physical column.
- Physical door operation is outside this package and remains disabled. Do not infer door readiness from payment or entitlement success.
- The daily health-retention endpoint is scheduled in `vercel.json` for 06:30 UTC and requires its worker secret. This verifies schedule configuration, not a completed hosted cron invocation.
- This candidate does not include the independent OTP acceptance migration; preserve and apply that workstream only according to its own reviewed release package.

## Verification limitation

Repository tests and static SQL safety assertions are included. No live database was contacted and no migration was executed for this preparation. A PostgreSQL execution against a disposable schema should be completed before applying the package to any shared environment.
