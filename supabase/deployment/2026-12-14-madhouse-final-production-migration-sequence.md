# Madhouse Production migration sequence

Production application baseline: `3dfa186d283a9d47439d37e8824cb3c86ec74d5`.
Consolidated release branch includes the synthetic access guard correction `088ce5e` and the class-booking application restriction from `f0581db`.

## Migration status

The release contains three Madhouse acceptance migrations. Active Sports acknowledgement and the Day Pass acceptance migration have already succeeded in Production. Their bodies must not be replayed. Only the class-booking launch gate is a new apply step in this sequence. Historical Finance migrations remain baseline dependencies and are not replayed.

| Order | Migration | Production action | SHA-256 |
|---:|---|---|---|
| 1 | `supabase/migrations/2026-12-17-madhouse-active-sports-exception-acknowledgement.sql` | Already applied. Verify/register ledger entry only; do not rerun SQL body. | `28f787941f5d1bc091092fe64d1e9cba90e905a12a7464183e2408b769019595` |
| 2 | `supabase/migrations/2026-12-18-production-madhouse-day-pass-acceptance.sql` | Already applied. Verify/register ledger entry only; do not rerun SQL body. | `2cfa04e9abc9e9fc261c058dec2b5c1c714553056ec55e13df4f6f4356726ca4` |
| 3 | `supabase/migrations/2026-12-20-madhouse-class-booking-launch-gate.sql` | Apply once if not already registered; guarded to disable only new Madhouse customer bookings. | `c58dcbe04a78284565c228135103231d57daeddc55e5da71a55cbea3d19e34cc` |

## Execution order

1. Run `2026-12-14-madhouse-final-production-preflight.sql` read-only. Require all `BASELINE_VERIFY` rows to be `BASELINE_VERIFIED`, the first two acceptance migrations to be `ALREADY_APPLIED_LEDGER_VERIFIED` (or ledger-missing registration status after confirming their successful execution), and the class gate to be the only `DELTA_CANDIDATE`. Stop on any checksum conflict or missing prerequisite.
2. Do not rerun the Active Sports or Day Pass migration bodies. Apply only `2026-12-20-madhouse-class-booking-launch-gate.sql` if its exact checksum is unregistered. Stop if a different checksum is recorded.
3. Run `2026-12-14-madhouse-final-production-postflight.sql` and require every check to pass. This verifies the class-booking insert trigger, private control table, disabled Madhouse value, preserved synthetic access protection, and closed joining/Day Pass gates.
4. Run `2026-12-14-madhouse-final-production-ledger-registration.sql`. It records the two already-applied migrations and the class-gate migration by checksum after verifying installed effects; it never executes migration bodies.

The class gate blocks new booking inserts for Madhouse at the database trigger while leaving timetable reads, existing booking updates/cancellations and other tenants' default-enabled behavior intact. Public joining, Day Pass acceptance, existing-member invitations, collection initiation and physical door operations remain closed.
