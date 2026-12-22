# Madhouse Production Launch Release Candidate

**Production baseline:** `353ff87a55dd7977fe4a261360b438528df3bcf0` (`3dfa186` plus already deployed follow-up release corrections)
**Release title:** `Madhouse Production Launch – Member Access, Payment Integrity & Club Operations`
**Branch:** `release/madhouse-production-launch-2026-12-20`

## Included application commits

- `6586091af8abd939b6fdffa592394e1a57fdbe07` — invitation redemption and verified-email membership auto-link.
- `3e496eb20671b6c97b1ab86e198704bb8b243112` — paid membership coverage and Stripe refund/dispute reversal handling.
- `63b44156dd20ef013c3d9838ecee6528b78e24fb` — Club operations dashboard, simplified Finance history, credential viewing, Golden Ticket checkout presentation.
- `151c00c7bc6dfd119b5715d6305ea33c368420eb` (integrated as `294e9b6`) — Member Area logo, Balance management, membership controls, price match, Gym Access and Promotions presentation. No SQL changes.
- Release-specific correction: arrears overview includes only due dates in the preceding seven days and filters all operational rows through the member’s active home venue and existing staff location authorisation. Older arrears remain in billing management.

## Migration order and Production action

The migrations in this table are dependencies of the release. The initial auto-link migration was already applied and registered in Production; **do not run its body or registration again**. Confirm its existing ledger entry and checksum only.

| Order | Migration | Production action | SHA-256 |
|---:|---|---|---|
| 0 | `supabase/migrations/2026-12-20-madhouse-auto-link-verified-membership.sql` | Already applied and registered. Read-only ledger verification only. | `4f5cbb025b7481e4efaa672f15b9345285867f5fed26c71047f14bd48726a84e` |
| 1 | `supabase/migrations/2027-03-29-production-madhouse-membership-coverage-integrity.sql` | **Already applied and registered in Production. Read-only checksum verification only; do not rerun.** | `f5f9a4cca57eb102acd42e6029c754c4c08228ff0ef3c3bea297f33aa4d5afbd` |
| 2 | `supabase/migrations/2027-03-30-production-madhouse-settled-payment-coverage-replay.sql` | **Production has a modified safe implementation installed and this migration is unregistered. Do not replay or register this published checksum.** | `e3b4341fd84c4e129d5920303a121825b0548d57c8fa3024b0a3b1e772d5f97a` |
| 2a | `supabase/migrations/2027-04-02-madhouse-settled-payment-coverage-production-reconciliation.sql` | Verify the installed function MD5 is `1349b9bfdce3e61842d25c0df72156b4`; preserve it, fix payment/obligation trigger row handling and keep retrospective cash receipts on their established billing anchor. Then run its postflight and distinct registration. | `62b23784d1935d76e293da0989637b1412d3f5e9165873bb5a2de0c12fd3d52a` |
| 3 | `supabase/migrations/2026-12-20-madhouse-club-operations-dashboard-and-credential-view.sql` | Apply once if absent from ledger; then run its guarded registration file. | `eb38796c527f738e65172904eb425424f7c764d13865f5f2fa6573ab93202e7b` |
| 4 | `supabase/migrations/2027-03-31-madhouse-legacy-payment-coverage-allocation.sql` | Apply once after read-only preflight; then run `2027-03-31-madhouse-legacy-payment-coverage-registration.sql`. No `club_memberships.updated_at` column is assumed. | `8229b6fb3f90b14ed286844ec2656b28fe454c56133747bb653a3cfd13419f39` |
| 5 | `supabase/migrations/2027-04-01-madhouse-manual-membership-payment-allocations.sql` | Apply once after order 4, then run its postflight and registration. Supports household payer terms, pre-paid future periods and retrospective covered periods; financial reporting counts a shared receipt once with per-membership allocations shown separately. | `df63322840bb8df42bd00734d899c6943931938da1e0591e922e7a5eda77c103` |

Run `2027-04-02-madhouse-payment-production-schema-preflight.sql` before any write. For each pending migration, stop on a different checksum. The two payment migrations and the reconciliation record have separate checksums. Do not add a `club_memberships.updated_at` column. Do not rerun a matching registered migration.

## Preserved release safeguards

- The existing Madhouse class-booking launch gate remains disabled.
- Existing Club Manager collection arrangements are not altered or taken over.
- The credential-view RPC only decrypts existing credentials, requires both `members.view` and `members.link_account`, and audits access. It does not mint, rotate, activate, or unlock credentials.
- Membership coverage follows fully settled, provider-verified billing obligations; refunds/disputes suspend access as defined by the payment-integrity migration. Existing venue IDs/location grants are preserved when validity end dates are refreshed.
- Forward payment-coverage replay records automated reconciliations in an append-only provider-event ledger (the prior helper attempted an actorless insert into `club_audit_events`, whose actor column is required). The replay is scoped to Production Madhouse and to existing paid/recovered obligations with settled payment evidence and exact membership/arrangement identity.
- Public joining, invitation, collection and physical-door gates are unchanged.

## SQL status

Production confirmed March 29 and December 20 entries. The March 30 helper is installed in a safer modified form but unregistered; verify and ledger the April 2 forward reconciliation separately. March 31 and April 1 remain outstanding. This checkout cannot connect to Production; Peter must run the consolidated read-only schema and ledger preflight.
