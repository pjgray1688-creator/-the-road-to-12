# Madhouse morning launch handover

Updated 3 December 2026 for `launch/madhouse-final`. Repository work is local only. This handover is not an approval to migrate, deploy, email members, change door control, or collect payments.

## Executive state

The existing Club Manager review staging, existing-member Stripe authorisation/obligation checkout, shared Club member profile, Coach, Member, finance and staffed Glow Zone workflows are present in the integrated application. Local behavioural coverage is strong, but acceptance against the isolated database and Stripe test accounts remains outstanding. The main release manifest remains unchanged. No production mutation, provider request, deployment or Git push was made.

Keep `R12_GOCARDLESS_COLLECTIONS_ENABLED`, `STRIPE_FRANCHISE_LIVE_ENABLED`, `STRIPE_PRODUCTS_SERVICES_LIVE_ENABLED`, `R12_EXISTING_MEMBER_STRIPE_PAYMENTS_ENABLED`, `R12_EXISTING_MEMBER_STRIPE_PAYMENT_EMAILS_ENABLED`, `R12_CLUB_MANAGER_MIGRATION_STAGING_ENABLED`, and member invitation/public join gates unset or `false`. Do not start billing just because R12 is deployed.

## Source-derived reconciliation

The private local preview independently read all supplied JSON and CSV exports. Raw member information and payment references were not included in this report.

| Evidence | Verified count | Meaning / limit |
| --- | ---: | --- |
| Distinct legacy identities | 713 | Rotherham 509 (branch 29650), Carlton 204 (branch 42925); no cross-branch identity collapse. |
| Live Active filter | 222 | Operator-confirmed 120 Rotherham + 102 Carlton. The supplied Active index independently identifies only 102 Carlton members; 120 Rotherham identity rows are missing. |
| Outside Active filter | 491 | Count arithmetic only (713 − 222), not a resolved member list. |
| Original backup `MemberType` | Active 380; Expired 220; Prospect 113 | Backup labels are a separate cohort, not the live Active filter. |
| Structured numeric `MembershipState` | 0: 113; 1: 102; 2: 220; 4: 158; unrecorded: 120 | State 4 appears to mean PaymentRequired but remains an inference. Codes 1/2 are not independently mapped to active/expired/cancelled. Do not use these as verified membership counts. |
| Recurring instructions | 449 | 358 Active, 89 Ended, 2 Ending; all cadence labels monthly. These are historical instructions, not authority or revenue. |
| Payment method records | 612 | GoCardless 368; Stripe 244. Fees 304; Fees And Purchases 220; None 88. “Usable” flags 379 are source claims only, not current authority. |
| Historical payment evidence exports | 4,206 rows | 2,449 rows include a reference; 2,445 distinct exact source references. They are evidence only and not new revenue. Export venue is not explicit in source filenames/headers. |
| Future payment evidence exports | 390 rows | 57 rows include distinct references. Reconcile against generated R12 obligations and provider events; never create charges from these rows. |
| Repeat/conflict and schedule exceptions | 4 duplicate membership numbers; 3 members with multiple active instructions; 12 members with both provider fee methods; 29 with multiple fee methods; 4 zero-value instructions; 443 CheckDate/NextDate differences | Resolve at person/obligation/provider level with branch + MemberId and exact provider references. |
| Lingering recurrence | 59 outside the confirmed Carlton filter; 199 Rotherham filter status unknown; 127 active instructions against expired membership dates; 355 active instructions with unmapped membership state | Do not decide collection from recurrence, a mandate, or an inferred state code. No cancelled-state mapping is verified. |

Product label examples include Golden ticket 7, Couples Membership 23, Family Membership 6, misspelled `FAMLIY membership` 6, YEARLY MEMBERSHIP 3, Discounted membership 28 and Unlimited Monthly membership 61. Some source rows carry multiple product labels. These counts do not establish price, paid-through date, permanent access, household payer, cash status or entitlement. The actual pre-existing Golden Ticket entitlement must remain the single verified entitlement; do not create or restore a duplicate.

The source folder does not contain dedicated individual lists for cash payers, annual/prepaid terms, lifetime/Golden Ticket corroboration, complimentary/staff entitlements, or household/special arrangements. Do not invent these. Product catalogue mappings, retained payment evidence and previous R12 records are evidence to review, not substitutes for person-specific paid-through or payer authority. No individual cash/prepaid coverage can be certified from the standalone lists because those lists are absent.

## Application readiness

| Surface | Locally verified | Awaiting acceptance / limitation |
| --- | --- | --- |
| Club | Consolidated shared member profile retains contact, access, household, membership, history, payments/orders and lifecycle controls. Existing-member Stripe controls are in the profile. Club Manager source preview separates active-index evidence from operator-confirmed counts and stages recurrence only behind a dedicated gate. | Isolated RLS/RPC test, responsive browser pass, and source staging/repeat-import test in isolated Supabase. Cash, household and special entitlements require case evidence and operator decisions. |
| Member | Existing account activation/linking, membership/household reads, payment history, booking, programme, training, shop, purchase history and access workflows have regression coverage. Member identity and terms remain server-controlled. | Isolated linked/unlinked member accounts, provider test flows and responsive browser acceptance. No real invitations, purchases or door checks. |
| Coach | Coach relationship scoping, programme builder/assignment, client workspace, training logs, check-ins, nutrition accountability and Member synchronisation have regression coverage. Relationship boundaries use member/assignment IDs, not matching names. | Isolated cross-coach/cross-client RLS and browser workflows; no invitations sent. |
| Glow Zone | Carlton-only, staffed reception, age/assessment, package, session, QR authorisation and minute handling have existing behavioral coverage. Credit allocation is webhook-driven and duplicate guarded. | Stripe test purchase success/failure/replay and staffed reception database/browser acceptance. No physical device or sunbed operation. |
| Payments and finance | Stripe/GoCardless ledgers remain separate; revenue, received/payout/settlement, outstanding and historical evidence are not blended. ABE recovery/category work remains exact and idempotent; the three separate £1 purchases are preserved. | Isolated financial recovery and exact source-reference matching. Do not process historical ABE recovery as new charges. Merchant routing and provider identities require test account evidence. |

### Existing-member Stripe workflow

Staff with the required membership/payment capabilities can stage card setup or an existing unpaid membership obligation from the existing profile. Hosted Setup Checkout uses the verified Franchise customer, displays the staged amount/cadence/first collection date and Stripe payment-method reuse agreement, and stores the same terms in SetupIntent metadata. A signed event marks only the payment method as authorised when the terms match the staged membership; recurring activation remains a separate manager-confirmed action with an explicit legacy collection stop check and delayed first due date. One-off Checkout is bound to one outstanding obligation and exact amount. None of these paths create a membership or joining fee.

Secure remote links, existing payment-setup email infrastructure and in-gym hosted authorisation are implemented behind disabled gates. Setup Checkout links explicitly expire after 12 hours and are one-use after completion; staff must send the bearer link only to the verified member. Do not add a QR shortener. Email delivery, signed webhook and subscription/obligation behavior still require isolated Stripe test acceptance. Failed/cancelled arrangements must be checked against provider status and pending payments before a replacement; no bulk linking or automatic collection.

## Release and migration sequence

The authoritative candidate production order, exact filenames, purposes, checksums and prerequisite notes are in [the final release manifest](../supabase/deployment/2026-12-03-madhouse-final-release-manifest.md). It contains 19 candidates; sequence is dependency order, not filename date. The three changes called out for recovery are #17 Stripe dispute/category history, #18 commerce category history and Stripe recovery, and #19 the Production-evidence-specific ABE category correction. Preserve #19 only for exact reviewed Production identities; it is never a generic isolated fixture migration. Never apply an entry already registered with the exact matching checksum.

For the isolated acceptance environment, first verify the target Supabase project is isolated, empty of copied Production personal/financial data, and uses test provider credentials. Reconcile its schema ledger, then apply only missing prerequisites and final-manifest entries #1–16 in dependency order. After the recurring handover foundation (#15–16) and provider identity/finance foundations (#7–14) are in place, add `2027-03-06-membership-schedule-materialization.sql` from [its isolated-only manifest](../supabase/deployment/2027-03-06-membership-schedule-materialization-isolated.txt). Apply generic recovery #17–18 from [the isolated recovery manifest](../supabase/deployment/2027-03-10-stripe-recovery-isolated-migrations.txt), then `2027-03-12-existing-member-stripe-payment-workflows.sql` from [its isolated-only manifest](../supabase/deployment/2027-03-12-existing-member-stripe-payment-workflows-isolated.txt). The 03-12 workflow requires the existing member import, schedule handover/materialisation, provider identity and billing obligation foundations. Do not apply Production-specific #19 to generic isolated data. The actual isolated schema ledger and each migration postflight determine what is missing; this repository does not prove application.

The 19 production-candidate hashes are in the release manifest. The isolated-only hashes at this checkpoint are:

| Isolated acceptance migration | SHA-256 |
| --- | --- |
| `2027-03-06-membership-schedule-materialization.sql` | `2b736c498d502efea4d5dc52bb769905169bba5a20d1a70512304576cab5eccc` |
| `2027-03-12-existing-member-stripe-payment-workflows.sql` | `9fec86a8e942094fcb52b78ec02e4808fc5c0348ee16b847741d2500a3c259cc` |

Recompute the artifacts before any operator application:

```sh
shasum -a 256 supabase/migrations/2027-03-06-membership-schedule-materialization.sql \
  supabase/migrations/2027-03-09-stripe-dispute-import-and-commerce-classification.sql \
  supabase/migrations/2027-03-10-commerce-reporting-category-history-and-stripe-recovery.sql \
  supabase/migrations/2027-03-11-abe-sachet-reporting-category-correction.sql \
  supabase/migrations/2027-03-12-existing-member-stripe-payment-workflows.sql
```

Do not run the Production preflight, apply migrations, register ledger rows, or configure/resume the isolated project as part of this task.

## Operator acceptance — shortest safe order

1. Review this document, the release manifest, and the current disabled gates. Confirm the 120 Rotherham Active identities source gap and obtain the missing authoritative index, Club Manager state-code legend, and person-specific cash/prepaid/lifetime/household/staff arrangements. Keep Club Manager in charge of current collections.
2. Verify the existing isolated Supabase project and branch-specific Preview configuration using [the hosted Stripe runbook](r12-hosted-stripe-test-acceptance.md). Its old branch reference is corrected to `launch/madhouse-final`; verify current dashboard state rather than relying on repository text. Never pull or print secrets.
3. Apply only missing isolated prerequisites and migrations in section order. Run each isolated postflight and validate RLS, staff/member/coach scoping, staging rerun idempotency, duplicate event handling, disabled collection/invitation gates, and that no access/membership changes arise from preview or consent alone.
4. Test existing-member Stripe using isolated disposable identities: verified existing Stripe customer reuse; unlinked customer binding only after identity review; setup link completion; wrong merchant/signature/term mismatch rejection; replay; expired card replacement; cancelled GoCardless handover only after exact mandate ownership/account/status and a confirmed external cutoff; one-off existing obligation exact amount; pending payment overlap refusal; cancelled/failed setup; QR/open-in-gym flow. Confirm card authorisation alone produces no subscription, charge, membership or access change. Confirm recurring activation uses the existing price/cadence/next due and no proration/joining fee; one-off payment settles exactly one obligation.
5. Run Stripe Franchise test-mode joining, Stripe Products & Services routing, GoCardless read-only identity/mandate verification, Glow Zone purchase success/failure/duplicate-webhook, member and coach cross-account scenarios, and the three distinct ABE test fixtures. Do not use a Production URL, account, credential or webhook endpoint.
6. Complete browser acceptance at desktop and mobile, then document exact deployment commit, migration ledger checksums/postflights, isolated account suffix, event type IDs, and sanitized outcomes. No member invitations until integrations, reconciliation, migration, and operator sign-off are complete.
7. Before any billing cutover, two authorised managers approve a row-level verified membership, payer, provider/merchant, exact amount/cadence, genuine next due/paid-through, authority/consent, pending provider payment, generated obligation, failed/retry state, Club Manager final batch and cutoff. Pause legacy submission at the confirmed cutoff, reconcile its final batch, exclude submitted/pending items, activate only explicitly approved R12 arrangements, and reconcile the first R12 payment to the provider and ledger. Keep collection flags disabled until that approval window. Membership access is reviewed separately; never revoke verified prepaid, cash, lifetime or complimentary access because payment proof is absent.
8. If eventually approved for Production, run read-only Production preflight and compare its migration ledger/checksums first; apply missing reviewed migrations through the approved release process only; postflight each change; then deploy in its approved order. Keep public joining/invitations disabled during billing migration. Rotherham physical door activation is at least one full week after actual Member app rollout; Carlton installation remains separate.

No test in this autonomous session used a database, browser, provider, deployment or physical door. These steps are acceptance requirements, not claims of completed acceptance.

## Rollback and recovery

Do not reverse financial history or delete member/access evidence. Stop at the first checksum or postflight mismatch. Keep collection/email/invitation flags disabled. A failure in an isolated test should be repaired forward in that isolated database or the disposable test data reset through the approved isolated procedure. If a production release is later approved, use the reviewed forward correction/rollback procedure for the specific migration; do not drop ledger, payment, household, entitlement or audit records. A submitted provider payment cannot be undone by disabling the R12 worker; reconcile it in the owning provider account and apply the separately approved refund/cancellation process if appropriate.

## Post-launch backlog

- POS stock, supplier purchase orders, goods received, stocktakes, transfers, wastage, margin and low-stock controls.
- Only after operational data quality is established: modest retention/acquisition report refinements based on verified cancellations, received payments, attendance and expiring prepaid terms.
