# Madhouse launch readiness progress

Last updated: 2026-12-03
Branch: `launch/madhouse-final`
Committed checkpoint: `f7f9ce522887d8fec5a06714d5f491c2067d88e4`

This is a resumable operational checkpoint. Private Club Manager source files remain outside Git; all local analysis is aggregate-only.

## Workstream status

| Workstream | Inspected / implementation | Validation | Acceptance still required |
| --- | --- | --- | --- |
| A. Prior implementation closeout | Existing-member Stripe setup, recurring activation and obligation payment link reviewed. Shared member profile is the authoritative rendering/control surface. Hosted setup now displays the staged amount, cadence and first due date, requests Stripe payment-method reuse consent, binds those terms into signed SetupIntent metadata, and rejects a webhook with mismatched/missing consent. | 29 focused migration/payment tests and 284 Coach/Glow/Finance/Member/provider tests pass; TypeScript passed after this change. | Isolated database, test merchant and email delivery confirmation. No provider calls performed. |
| B. Legacy membership reconciliation | Corrected Active-filter cohort logic: no inference from Rotherham recurrence/method exports. Original backup `MemberType` values remain separate from Active filter and structured numeric type/state. Added a disabled-by-default persistence gate for private source staging. | Fresh read-only local preview of all supplied JSON/CSV: 713 identities, 222 operator-confirmed Active count, 491 arithmetic outside count; 449 instructions; 612 methods; 4,206 historical and 390 future evidence rows; 0 schema/provenance errors. Focused source/staging tests pass. | Active identity index missing 120 Rotherham rows; state-code legend unresolved. Dedicated individual cash/prepaid/lifetime/complimentary/staff/household lists absent. Product labels do not prove individual entitlements. DB staging requires operator-configured isolated Supabase. |
| C. Club profile / D. Club UI | Existing shared profile retains contact/access, membership, household, induction, payment/history/order controls. Account linking now sits in a collapsed progressive-disclosure section. Repaired stale tests that asserted pre-consolidation profile component placements. No broad rewrite. | 164 targeted Club/member lifecycle/access/manager/import/release tests pass. | Isolated DB/RLS and human desktop/tablet/mobile browser acceptance. |
| E. Payments and finance | Existing separated Stripe/GoCardless/provider/commerce/settlement projections and financial recovery work reviewed. Exact ABE correction remains intact. Historical Club Manager payments remain evidence, not extra revenue. | 284 targeted Coach/Glow/Finance/Member/provider tests pass. | Isolated database recovery, provider routing/settlement, and test payment acceptance. |
| F. Coach | Existing Coach authentication, relationship-scoped roster, programme builder/assignment, logs, nutrition accountability and Member synchronization reviewed through existing behavioural tests. | Coach suite included in 284 passing targeted tests; relationship checks key on assignment/user IDs. | Isolated cross-coach/client RLS and browser acceptance. |
| G. Member | Existing account/claim, membership, payment history, access, bookings, training, shop/order and settings flows reviewed through existing behavioral tests. | Member suite included in 284 passing targeted tests. | Isolated account/provider/browser acceptance; no invitation or purchase sent. |
| H. Glow Zone | Existing Carlton-only staffed reception and QR/minute purchase/session boundaries reviewed; no hardware flow added. | Glow Zone tests included in 284 passing targeted tests. | Stripe test purchase success/failure/replay and staffed reception DB/browser acceptance. |
| I. Security/shared platform | Existing capability/tenant/RLS, member/Coach isolation, outbox gates and webhook boundaries reviewed. Setup event confirmation now also requires signed exact-term metadata. | Targeted tests and TypeScript pass; full suite, lint and build pending final pass. | Isolated auth/RLS replay tests. |
| J. Release preparation | Preserved 19-entry production manifest and wrote a consolidated morning handover with migration sequence, cutover safeguards and acceptance plan. Corrected hosted Stripe runbook's stale branch name. 03-06 materialisation and 03-12 new-member workflow remain isolated-only. | Manifest hash audit and final checksums pending. No migration applied. | Operator verifies isolated Supabase before any test migrations; production history/preflight remains operator task. |

## Source evidence already recorded

Detailed safe aggregates and operator steps are in [the morning handover](madhouse-morning-launch-handover.md). The caller may supply operator-confirmed Active counts (120/102); only supplied active-index rows count as identity evidence (102 Carlton, 0 Rotherham). Historical and future CSV evidence is now included in totals; its filenames/headers do not establish venue, and exact references must be reconciled to existing R12/provider evidence without re-import as revenue. `MembershipState` numeric semantics remain inferred unless independently established.

## Latest local validation checkpoint

- `npx tsc --noEmit`: passed after hosted consent changes.
- Targeted Coach/Glow/Finance/Member/provider tests: 284 passed.
- Targeted Club member/profile/migration/release tests: 164 passed.
- Full direct suite (`node --import tsx --test tests/*.test.ts`): 1,954 passed, 16 failed, 1 skipped (1,971 total). Compared by exact test name to the committed-head baseline log: 27 baseline failures; 11 now pass; 16 names remain; no newly failing name. Remaining baseline failures: “account presents consumer sections without backend or recovery jargon”; “Club operations use the approved proportional Madhouse banner and light navigation”; “Glow Zone apps and reception read opening hours from one database source”; “customer profiles show telephone and require members.view capability”; “Glow Zone uses the retained verification record and never bypasses missing status”; “Club shell constrains identity and preserves venue navigation”; “member shop keeps compact category chips and the brand select below search”; “staff checkout presents a real physical location context”; “Staff page removes the eyebrow and hides active prepared identities and Shannon”; “import is exact, manual, idempotent and never creates inventory”; “Glow Zone setup preserves records and grants no membership or credit”; “member Today and Coach return navigation lead to the R12 member app, not Club”; “staff claim shows verified-email activation and a role-aware success state without member onboarding”; “import queues activation only after the real execute RPC and leaves queue failure non-fatal”; “important queued mail schedules a post-response worker nudge through the protected outbox route”; “Home hydrates server workout state before rendering workout controls”. Some remaining checks are source-structure assertions; they remain failures and are not represented as passing behavior.
- `npx tsc --noEmit`: passed before final build; production build also completed its TypeScript phase successfully.
- `npm run lint`: 0 errors, 3 existing warnings (Coach account navigation and two `<img>` usage warnings in Member training components).
- `npm run build`: passed; 159 static generation tasks completed.
- Migration manifest validation: all 19 production-candidate checksums match; orders consecutive; 03-12 existing-member workflow is excluded from Production and present only in its isolated manifest. Isolated 03-06 and 03-12 hashes are recorded in the handover.
- `git diff --check`: passed before the final run; repeat after final documentation edits.
- Standard `npm test` wrapper had a recorded sandbox IPC `EPERM`; full suite was run with the direct Node/tsx runner. Exact committed-head baseline log remains outside Git at `/tmp/r12-head-baseline-tests.log`; do not commit temp files.

## Safety invariants

No production reads/writes or migration application, provider calls, live collection, invitations, door operations, deployment, push, or change to Club Manager has occurred. Existing and newly added collection/email gates remain disabled. No private source data is to be staged or committed.
