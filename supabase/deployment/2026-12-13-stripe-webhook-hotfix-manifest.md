# Production Stripe webhook hotfix

Status: **base hotfix deployed to Production; corrected supplemental Commerce Connect application change is included in the consolidated Preview candidate only**. User-confirmed base deployment: commit `ed2fe35464120a998ab091b37fa704e766793e01`, deployment `dpl_6c4Axr8sWEov3pWWQZBVSdVA69qj`. The classification-ledger migration was successfully applied during that hotfix. No Production deployment or migration of the supplemental correction is authorized by this manifest.

## Scope

- Franchise: classify signed Connect PaymentIntent failure, success, and processing events in a durable provider-event ledger. Do not mutate R12 membership, payment, subscription, collection, or access state; Club Manager retains collection authority.
- Products & Services Classes: durably classify events without class booking metadata as `non_class_event`; keep incomplete class metadata and failed class RPC processing as retryable errors.
- Products & Services Commerce: preserve strict merchant/account/session matching. If an expired Checkout belongs to a missing or mismatched legacy attempt, record that classification and leave the order/payment attempt untouched. Classification idempotency is scoped by merchant and processing context, so the same provider event can be recorded once for Classes (`non_class_event`) and separately for Commerce (`commerce_attempt_missing` or `commerce_attempt_mismatch`).
- Accept the actual Stripe Checkout Session formats `cs_test_…` and `cs_live_…` in the hotfix ledger, RPC, and relevant application validation.
- No payment creation, live collection enablement, endpoint-secret changes, or credentials changes.

## Migration state and Preview requirement

Production must not apply or register this migration again. The applied migration is `supabase/migrations/2026-12-13-stripe-webhook-classification-ledger.sql`, SHA-256 `dc8c856d2cfb14b486bb5399a42c9cf2ed31d227b95f8d7eb4eda3c7ca1a64de`. Its Production application and successful deployment at the commit and deployment above are confirmed by the operator. The final Madhouse migration list intentionally does not contain it as pending work.

The corrected supplemental `supabase/migrations/2026-12-13-stripe-webhook-connect-event-context.sql` has SHA-256 `178b7f0e458560dcef606747a758a6dc63fa5c22b5fc78acc276e71af87998e7`. It is a Preview candidate after the base ledger migration. Apply only if absent from the Launch Testing ledger and stop if a different checksum is recorded. It has not been authorized for Production application.

Before deploying this merged candidate to the existing Launch Testing Preview, inspect that isolated project's migration ledger read-only. Apply and register the base migration there only if absent, with the exact checksum above; stop on checksum drift. Apply the supplemental migration only after the base ledger is verified, and only if absent at the corrected checksum above. Run `supabase/verification/2026-12-13-stripe-webhook-hotfix-postflight.sql` after application. Use `supabase/deployment/2027-03-launch-testing-migration-ledger-readonly.sql` for the complete candidate comparison. Never run this Preview check against Production as an application step.

The migration creates an append-only event classification ledger with a unique key per merchant, processing context, and Stripe event. It is inaccessible to anon, authenticated, and direct service-role table access; the narrowly validated `SECURITY DEFINER` RPC is executable by `service_role` only. It does not update any order, payment, membership, entitlement, or recurring arrangement.

## Deploy and recovery sequence

1. The deployed hotfix commit and deployment are recorded above. Do not redeploy this isolated hotfix independently.
2. For the consolidated Launch Testing Preview, deploy the merged release-candidate branch after verifying its Preview project and test environment.
3. Keep Stripe keys, account bindings, webhook secrets, live collection switches, and Club Manager's handover cutoff unchanged.
4. In Preview, verify Connect classifications, Commerce expiry classifications and unchanged order/payment state, and class event processing. Resends are idempotent by Stripe event ID in both classification and business ledgers.
5. Keep R12 recurring collection initiation disabled.

## Rollback

If webhook processing errors continue, roll Production traffic back to `dpl_AezAMuEK7dethGBANFTiTxxWGvpz`. The migration is additive: leave the classification table and function in place; do not drop event evidence or restore an old database backup as a rollback. Stop resending events until the cause is understood. After a forward correction, replay the same Stripe event IDs; unique event ledgers prevent duplicate classification or fulfilment.

## Validation evidence

- Focused webhook recovery tests: 4 passed, including valid `cs_test_`/`cs_live_` IDs and scoped classification keys. The merged release candidate reruns these tests together with the joining and existing-member acceptance suites.
- Historical evidence from the standalone Production hotfix branch (not the consolidated candidate): 1,910 passed, 19 failed; lint reported 3 existing warnings; Turbopack build generated 157 static pages. Consolidated-candidate validation is recorded with the release commit and must be evaluated independently.
- `git diff --check`: passed.
