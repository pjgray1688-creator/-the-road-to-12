# Production Stripe webhook hotfix

Status: **first hotfix deployed; supplemental Commerce Connect classification is being prepared after the 10:14 UTC replay rejection**. Production base before the first hotfix was commit `8ead3d29737577b23d1294e172c1ce332edfb55a`. The release remains independent of the unfinished `launch/madhouse-final` integration release and does not include Preview commit `0fa63f9`.

## Scope

- Franchise: classify signed Connect PaymentIntent failure, success, and processing events in a durable provider-event ledger. Do not mutate R12 membership, payment, subscription, collection, or access state; Club Manager retains collection authority.
- Products & Services Classes: durably classify events without class booking metadata as `non_class_event`; keep incomplete class metadata and failed class RPC processing as retryable errors.
- Products & Services Commerce: preserve strict merchant/account/session matching. If an expired Checkout belongs to a missing or mismatched legacy attempt, record that classification and leave the order/payment attempt untouched. Classification idempotency is scoped by merchant and processing context, so the same provider event can be recorded once for Classes (`non_class_event`) and separately for Commerce (`commerce_attempt_missing` or `commerce_attempt_mismatch`).
- Accept the actual Stripe Checkout Session formats `cs_test_…` and `cs_live_…` in the hotfix ledger, RPC, and relevant application validation.
- Products & Services Commerce: signed `payment_intent.payment_failed|succeeded|processing` events with a valid Stripe Connect application ID and positive application fee are durably classified as externally managed only when `metadata.payment_attempt_id` is absent. A present R12 attempt reference proceeds through the normal Commerce path; malformed present references remain fail-closed. No collection state changes.
- No payment creation, live collection enablement, endpoint-secret changes, or credentials changes.

## Payment-acceptance branch coordination

The separate `test/madhouse-payment-acceptance` worktree contains a Glow Zone-specific Commerce webhook branch before the generic attempt handler. When this hotfix is folded into that release candidate, keep the Glow Zone handler first and place the Connect-origin classification immediately after it, before generic `payment_attempt_id` validation. The current Production hotfix remains based on the deployed Production handler and is not merged into that feature branch automatically.

## Required migrations

1. Run `supabase/deployment/2026-12-13-stripe-webhook-hotfix-preflight.sql` against Production read-only and inspect the actual `r12_schema_migrations` ledger, the three reported Commerce attempts, and Class RPC state. The current session has no Production Supabase SQL connection, so the installed ledger has **not** been independently verified. Stop if the ledger is absent, either baseline checksum differs, the new migration is present with a different checksum, `club_payment_attempts` is absent, or a required reconciler is missing.
2. The context-scoped classification ledger is installed and registered at SHA-256 `dc8c856d2cfb14b486bb5399a42c9cf2ed31d227b95f8d7eb4eda3c7ca1a64de`.
3. Apply the supplemental `2026-12-13-stripe-webhook-connect-event-context.sql` migration only after reviewing its complete transactional SQL and verifying the baseline row remains installed. Its SHA-256 is `178b7f0e458560dcef606747a758a6dc63fa5c22b5fc78acc276e71af87998e7`. This migration only widens classification validation for verified Connect-origin events at the Products & Services Commerce endpoint; it does not alter collection or fulfilment state.

The migration creates an append-only event classification ledger with a unique key per merchant, processing context, and Stripe event. It is inaccessible to anon, authenticated, and direct service-role table access; the narrowly validated `SECURITY DEFINER` RPC is executable by `service_role` only. It does not update any order, payment, membership, entitlement, or recurring arrangement.

## Deploy and recovery sequence

1. Confirm the Production deployment still matches the base SHA above, keep Stripe keys, account bindings, webhook secrets, and live collection switches unchanged, and verify the three existing webhook destination URLs remain correct.
2. Apply and verify the migration as above.
3. After the supplemental migration and ledger row are verified, deploy the reviewed head of `hotfix/stripe-webhook-recovery-2026-12-13` to Production. The latest reviewed candidate must first appear as a `READY` Preview with `target: null`; deploy that exact SHA only.
4. Confirm the three URLs return successful signed delivery responses. Re-enable a disabled Stripe endpoint only after it passes a signed recovery delivery. Resend the existing failed event IDs from Stripe; do not create test payments.
5. Verify Connect classifications in the new ledger; verify Commerce expiry classifications and that no order/payment state changed; verify actual class payment events in `club_class_payment_events` and the resulting booking state. Resends are idempotent by Stripe event ID in both classification and business ledgers.
6. Keep R12 recurring collection initiation disabled and do not change the Club Manager handover cutoff or ownership.

## Rollback

If webhook processing errors continue, roll Production traffic back to `dpl_AezAMuEK7dethGBANFTiTxxWGvpz`. The migration is additive: leave the classification table and function in place; do not drop event evidence or restore an old database backup as a rollback. Stop resending events until the cause is understood. After a forward correction, replay the same Stripe event IDs; unique event ledgers prevent duplicate classification or fulfilment.

## Validation evidence

- Focused webhook recovery tests: 5 passed, including valid `cs_test_`/`cs_live_` IDs, scoped classification keys, all three Connect PaymentIntent event states, missing and malformed attempt metadata, and the normal R12 failure-event path.
- Full suite on the corrected code: 1,912 passed, 19 failed in existing unrelated Club, Glow Zone, GoCardless, Member, Coach, and UI contract tests (1,931 total).
- `npm run lint`: passed with 3 existing warnings.
- `npm run build`: passed with Turbopack. The default workspace build required a local dependency copy in the temporary worktree; the code itself compiled and all 157 static pages were generated.
- `git diff --check`: passed.
