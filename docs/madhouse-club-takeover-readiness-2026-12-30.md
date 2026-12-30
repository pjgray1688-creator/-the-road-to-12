# Madhouse R12 Club takeover readiness — 30 December 2026

## Verified baseline
- Production project: `the-road-to-12`; latest observed production deployment `dpl_Eo8xd7fYtgDx3CvTQV9PyV3q2W45` is READY and built from `1f03a404813caf671e84874645e1cbc674402aa3` on `work/madhouse-production-readiness-2026-12-27`.
- The current checkout is a clean worktree at that same commit. A separate local worktree for the primary branch has different, older/divergent local commits; do not merge it without reviewing the remote history.
- No live database changes, live payments, messages, or door actions have been performed by this sprint.

## Progress checklist
| Area | Priority | Status | Evidence / next step |
|---|---:|---|---|
| 1. Club baseline/navigation audit | P0/P1 | AMBER | Current production deployment and source commit verified; Club routes inventoried. Communications and overview were traced through UI, server actions, capabilities, and SQL. Broader authenticated desktop/mobile acceptance is unavailable here. |
| 2. Member communications | P1 | AMBER | Communications is now a direct desktop/mobile nav item; member profiles get an authorised Message member action. Added one-to-one in-app queue/history, unambiguous account resolution, idempotency, actor audit, read/email status, and explicit group channel breakdown/history. Test coverage is local policy only. New 04-45 must be applied and DB/app delivery verified before release. No messages were sent. |
| 3. Daily overview | P1 | AMBER | Existing overview and four operational alert categories exist in source; reconcile list/count and failed-load behaviour, then test. |
| 4. Member directory/profile | P1 | AMBER | Canonical access projection, lifecycle filters, shared-holder UI and management actions exist; verify end-to-end source paths and role gating. |
| 5. Payment recovery/access | P0 | AMBER | Existing Pay Now, 04-44 GoCardless account binding, retry/grace and access projections exist. Production records require read-only Supabase verification. |
| 6. Finance/reconciliation | P0/P1 | AMBER | Provider-specific ledgers/reconciliation pages exist. The requested eight current discrepancies cannot be identified from repository source; obtain current read-only production query results before declaring cleared. |
| 7. January payment takeover | P0 | RED | Code supports external legacy reconciliation and R12 arrangements, but live collection ownership and provider mandates require read-only provider/database evidence plus an authorised handover decision. No collection activation performed. |
| 8. Staff operations/permissions | P1 | AMBER | Capability infrastructure is in place. Validate effective live roles and venue permissions before role-specific acceptance. |
| 9. Classes/PT/transformation | P1 | AMBER | Classes/PT and transformation routes exist; inspect real booking transactions, capacity/credit behaviour, and management actions. |
| 10. Shop/stock/Glow Zone | P1 | AMBER | Commerce/fulfilment and supplier workflows exist; assess actual action transitions and mobile presentation. Glow Zone remains Carlton-only per existing configuration. |
| 11. Door access | P0 | AMBER | Existing access projection and cloud route are present. Hardware/device health and actual Rotherham/Carlton commissioning cannot be verified without controlled on-site acceptance. |
| 12. Club UI/mobile | P1 | AMBER | Shared responsive shell exists. Continue route-level responsive audit; no authenticated browser session is currently available. |
| 13. Security/data integrity | P0 | AMBER | Existing server capabilities, RLS migrations, webhook signatures and idempotency protections reviewed in relevant areas. Database/runtime verification remains external. |
| 14. Acceptance | P0/P1 | AMBER | Targeted tests run per workstream; production records, external provider events, authenticated UI and hardware remain separate acceptance gates. |

## Decisions and blockers
- Member-facing individual in-app messages will not silently fall back to email/SMS. Unlinked customers must be identified as unable to receive an in-app message; group announcement email-only recipients are shown by count and name before confirmation.
- Production membership/payment/entitlement data cannot be verified by local code tests. Peter/ChatGPT must provide read-only Supabase/provider evidence for the eight discrepancies and takeover cohorts.
- No production schema or data changes are applied by this sprint. Any new migration will be separately listed and requires review/application before dependent releases.

## Completed source work
- Communications direct messages use the existing `club_member_notification_intents` inbox/outbox and notification-centre `gym_announcement` rendering. They are in-app only. A customer with no unique linked R12 account receives an actionable error; account ambiguity is not resolved by name/email guessing.
- Group announcements keep the pre-existing in-app-plus-email/email-only behavior, but preview and confirmation now expose exact recipient channels. History exposes linked-email and email-only delivery states, counts, timestamp and author name. Staff permission remains `members.communicate` on both server and database paths.
- Group targeting currently covers all eligible active members, venue, linked R12 accounts, and selected individuals. Membership-type, arrears, renewal, new-member, transformation, PT and class-participant targeting is still outstanding and is explicitly not represented as available.
- Existing recurring collection handover runbook: [madhouse-recurring-collection-handover.md](madhouse-recurring-collection-handover.md). It keeps workers disabled until provider ownership and cutoff are confirmed.
- Routes reviewed include Club overview, member directory/profile, messaging, payment/reconciliation, membership billing, orders/collections, supplier orders, classes/PT, transformations, staff operations, access and finance. This is source review, not authenticated functional acceptance.

## Current release gate
- Migration `2027-04-45-madhouse-direct-member-messaging.sql` is new and unapplied. The updated broadcast UI refuses to present a send confirmation if the migration’s channel breakdown is missing. Do not deploy this source until migration review/application and a controlled preview test.
- No local Postgres server/client, authenticated browser session or production Supabase connection was available. SQL execution, actual email-worker delivery, Member app inbox delivery, provider reconciliation, production customer records and physical access therefore remain unverified.
