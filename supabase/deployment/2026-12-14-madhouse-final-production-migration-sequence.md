# Madhouse final Production migration sequence

Prepared from the requested workstreams: authentication/registration/password security `83229cc4fe4047df378c0ebe2275d575de2f8bf5`, membership/health/passes/Balance `f33ae486abc49ffcb3c9845788c165cc39982298`, and Club/Finance/Retail `40fdba3157be51f9abcd88be56013a4e2f65bd6e`.

## SQL Editor workflow

1. Run `2026-12-14-madhouse-final-production-preflight.sql`. It is read-only. Apply a migration only when its ledger result is `NOT_REGISTERED` and its own preflight accepts the live schema. A matching entry is already registered; skip it. Stop on `CHECKSUM_CONFLICT` or missing prerequisites. A schema that is partly installed but unregistered needs its migration's own postflight reviewed before deciding whether to apply; do not blindly replay a historical migration.
2. Apply only rows whose exact migration/checksum pair is `NOT_REGISTERED` in the preflight. Skip every matching existing ledger entry; stop on checksum conflicts. Each source file contains its own transaction and guards. The operational acknowledgement depends on the Active Sports cycle migration. The synthetic-acceptance migration follows its workflow dependencies; the final Day Pass acceptance successor is last and creates its separate gate disabled.
3. Run `2026-12-14-madhouse-final-production-postflight.sql`. All rows must return `passed=true`. Do not register if any check fails.
4. Run `2026-12-14-madhouse-final-production-ledger-registration.sql` once. It rechecks the installed effects and checksum conflicts, registers only exact full-path checksums, and verifies the ledger in the same transaction.

No migration or ledger entry was applied during preparation. The requested release authorizes preparation only; Production execution remains a separate operator action.

## Ordered forward migrations

| Order | Migration | Purpose | SHA-256 |
|---:|---|---|---|
| 1 | `supabase/migrations/2026-12-14-madhouse-finance-classification-acceptance.sql` | Canonical finance classification and scoped finance reports | `01e544440208115495302164783f24a6dd837b3412a7f60308f752a374b6e91a` |
| 2 | `supabase/migrations/2026-12-15-madhouse-finance-actual-transaction-dates.sql` | Supersedes finance report definitions with provider receipt/charge date handling; depends on #1 | `905461ca421438069729e1c85cea8dae65d91cf956ec0887266351715e38e088` |
| 3 | `supabase/migrations/2026-12-15-madhouse-finance-membership-cash-history.sql` | Read-only reporting of actual cash-settled membership obligations | `ffb3facbaf516e9d186c866967a044b9edba58e6bf49a395165d472a0e17befe` |
| 4 | `supabase/migrations/2026-12-14-madhouse-system-administrator-database-guard.sql` | Tenant-scoped system-administrator capability and sensitive Club operations | `987ccd4d2f4ffb53b17c67ae28352ebaec591a4f1b003d8538f7d479c6b50251` |
| 5 | `supabase/migrations/2026-12-15-madhouse-price-match-workflow.sql` | Audited price-match request and member checkout | `31a987829d1b387cf5c1a43195a562299ecd4d7a42c46eb24fd3c8e65c555357` |
| 6 | `supabase/migrations/2026-12-16-madhouse-active-sports-cycle-exceptions.sql` | Supplier cycle rollover and manually sourced stock exceptions | `58f10d6030ead4c3c0d2f971377a95c38dd0b1e8f2ff0ef4ced83f6244fe06f3` |
| 7 | `supabase/migrations/2026-12-17-madhouse-active-sports-exception-acknowledgement.sql` | Auditable staff acknowledgement while supplier exceptions remain open; depends on #6 | `28f787941f5d1bc091092fe64d1e9cba90e905a12a7464183e2408b769019595` |
| 8 | `supabase/migrations/2026-12-14-madhouse-pass-confirmation-venues.sql` | Pass email venue eligibility from issued gym entitlements | `90a43021edbbe8424cbb954ce9be7e3bc21cfd333ac03f87f0ce016ba33518c3` |
| 9 | `supabase/migrations/2026-12-14-madhouse-health-screening-documents.sql` | Versioned screening, declaration, private documents and retention | `cca31bcc2bf4588811c22596980670c17ebc1be0c32cf02157b84d563a909473` |
| 10 | `supabase/migrations/2026-12-15-madhouse-balance-card-split.sql` | Member Balance/card split and financial reservation pipeline | `9b54b0aec0e070a6669ef2381a77b690eb4833c0bd76832e4003479f9ca3e6e3` |
| 11 | `supabase/migrations/2026-12-16-madhouse-repeat-passes-and-card-balance.sql` | Repeat passes, member/staff card top-ups and staff split | `9be6e538e35ba10f56f48586be358cd6901f06c707a1a0dfbff76ea9d8ed046f` |
| 12 | `supabase/migrations/2026-12-14-production-madhouse-controlled-acceptance.sql` | Controlled synthetic acceptance allowlist and hard database guards | `f835851432c950ef967e855e1c9c8c7a456dbc06d419c570a5ef24c18fc5e286` |
| 13 | `supabase/migrations/2026-12-18-production-madhouse-day-pass-acceptance.sql` | Single-recipient £5 Day Pass acceptance and credential, classification, membership-status, and collection guards | `6410b1a0bb5ea0b5941e1f62847a816c9357c4a1c98068ee8f94413a37ee0611` |

## Cross-migration and release safeguards

- Finance reporting classification is installed before the later transaction-date replacement. Customer-funded Balance remains stored-value liability; top-ups and retail spends are not counted as duplicate sales. Existing canonical payment, refund, reversal, and provider-event idempotency paths remain authoritative.
- Balance/card functions use existing member and staff authorization, reserve/capture/release semantics and Products & Services routing. Memberships and gym passes continue to route to Madhouse Franchise.
- Health answers remain encrypted, RLS protected, and separated from declaration acceptance. The retention route is scheduled daily at 06:30 UTC and uses its worker secret.
- Repeat-pass and Balance SQL explicitly reject rows marked `acceptance_test`; existing-member invitation acceptance remains restricted to the existing two recipients. The final Day Pass migration adds a separate closed-by-default `testing3@r12.live` join window, blocks invitations to that address and permits only the single paid one-day entitlement. No permanent credential, billing arrangement or subscription is created for this synthetic test member.
- `vercel.json` retains billing, notification, health retention and both Active Sports schedules. The Active Sports expressions invoke twice on Tuesdays and Saturdays to handle the Europe/London clock transition. Confirm the Production Vercel plan permits multiple daily invocations before deployment; the workers do not submit supplier orders or fetch supplier data.
- GoCardless scheduled collections, general public joining, invitation campaigns and physical door activation remain gated separately. Applying migrations does not open the bounded acceptance window or initiate a payment.
