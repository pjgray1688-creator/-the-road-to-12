import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { handoverReadiness, parseRecurringScheduleCsv, previewRecurringScheduleImport, type RecurringScheduleRow } from "../lib/recurring-schedule-import";

const base = (patch: Partial<RecurringScheduleRow> = {}): RecurringScheduleRow => ({
  sourceScheduleId: "CM-001", organisationId: "org-test", venue: "Rotherham", memberReference: "member-test",
  payerReference: "payer-test", membershipReference: "membership-test", productReference: "product-test",
  provider: "gocardless", merchantAccount: "rotherham-test-account", stripeMerchantEntity: "unknown", providerCustomerReference: "CUTEST1", providerSubscriptionReference: "SBTEST1", mandateOrPaymentMethodReference: "MDTEST1",
  amountMinor: 4200, currency: "GBP", cadence: "monthly", lastSuccessfulPayment: "2099-01-01",
  nextVerifiedCollection: "2099-02-01", pendingProviderPaymentReferences: [], outstandingObligationReferences: [],
  pendingRetryStatus: "clear", providerNotificationRequirement: "10 calendar days advance notice", providerNotificationLeadDays: 10,
  providerNotificationEvidence: "evidence://synthetic-notice", instruction: "active", collectionAuthorityEvidence: "evidence://synthetic-authority", consentEvidence: "evidence://synthetic-consent",
  stripeMigrationOrReauthorisationEvidence: "evidence://synthetic-stripe-authorisation",
  stripeAuthorityState: "transferable",
  schedulingOwner: "Club Manager", ...patch,
});

test("schedule preview accepts explicit verified synthetic schedules without making rows actionable", () => {
  const preview = previewRecurringScheduleImport("org-test", [base()]);
  assert.equal(preview.readyForManagerApproval, true);
  assert.equal(preview.rows[0].actionable, false);
});

test("CSV import preserves provider references and pending-payment exclusions", () => {
  const csv = [
    "sourceScheduleId,organisationId,venue,memberReference,payerReference,membershipReference,productReference,provider,merchantAccount,stripeMerchantEntity,providerCustomerReference,providerSubscriptionReference,mandateOrPaymentMethodReference,amountMinor,currency,cadence,lastSuccessfulPayment,nextVerifiedCollection,pendingProviderPaymentReferences,outstandingObligationReferences,pendingRetryStatus,providerNotificationRequirement,providerNotificationLeadDays,providerNotificationEvidence,instruction,collectionAuthorityEvidence,consentEvidence,stripeMigrationOrReauthorisationEvidence,stripeAuthorityState,schedulingOwner",
    "CM-002,org-test,Carlton,member-2,payer-2,membership-2,product-2,gocardless,carlton-test,unknown,CUTEST2,SBTEST2,MDTEST2,4200,GBP,monthly,2099-01-01,2099-02-01,PMTEST2,,clear,10 calendar days advance,10,synthetic-notice,active,synthetic-authority,synthetic-consent,,unknown,Club Manager",
  ].join("\n");
  const [row] = parseRecurringScheduleCsv(csv);
  assert.equal(row.mandateOrPaymentMethodReference, "MDTEST2");
  assert.deepEqual(row.pendingProviderPaymentReferences, ["PMTEST2"]);
  assert.ok(previewRecurringScheduleImport("org-test", [row]).rows[0].issues.some(issue => issue.includes("Pending provider payments")));
});

test("missing authority, consent, amount or verified date fails closed", () => {
  const preview = previewRecurringScheduleImport("org-test", [base({ amountMinor: 0, nextVerifiedCollection: "", collectionAuthorityEvidence: "", consentEvidence: "" })]);
  assert.equal(preview.readyForManagerApproval, false);
  assert.ok(preview.rows[0].issues.some(issue => issue.includes("amount")));
  assert.ok(preview.rows[0].issues.some(issue => issue.includes("explicit ISO dates")));
  assert.ok(preview.rows[0].issues.some(issue => issue.includes("collectionAuthorityEvidence")));
});

test("repeated imports are detectable and duplicate schedule IDs cannot be imported twice", () => {
  const preview = previewRecurringScheduleImport("org-test", [base(), base()]);
  assert.equal(preview.readyForManagerApproval, false);
  assert.equal(preview.rows[1].duplicateOf, 0);
  assert.ok(preview.rows[1].issues.some(issue => issue.includes("Duplicate schedule row")));
  assert.equal(preview.fingerprint, previewRecurringScheduleImport("org-test", [base(), base()]).fingerprint);
});

test("already pending provider payments, obligations, freezes and cancellations are exclusions", () => {
  for (const patch of [
    { pendingProviderPaymentReferences: ["PMTEST1"] },
    { outstandingObligationReferences: ["OBLTEST1"] },
    { instruction: "frozen" as const },
    { instruction: "cancelled" as const },
  ]) {
    const row = previewRecurringScheduleImport("org-test", [base(patch)]).rows[0];
    assert.ok(row.issues.length > 0);
    assert.equal(row.actionable, false);
  }
});

test("provider references and account routing are validated without portability assumptions", () => {
  const gc = previewRecurringScheduleImport("org-test", [base({ mandateOrPaymentMethodReference: "cus_same_customer" })]);
  assert.ok(gc.rows[0].issues.some(issue => issue.includes("account-specific mandate")));
  const stripe = previewRecurringScheduleImport("org-test", [base({ provider: "stripe", merchantAccount: "acct_synthetic123", stripeMerchantEntity: "madhouse_franchise", providerCustomerReference: "cus_legacy", providerSubscriptionReference: "sub_legacy", mandateOrPaymentMethodReference: "pm_legacy" })]);
  assert.equal(stripe.readyForManagerApproval, true);
  assert.equal(stripe.rows[0].actionable, false);
});

test("materialization requires clear retry state, notification evidence, provider identity, and transferable Stripe authority", () => {
  const pending = previewRecurringScheduleImport("org-test", [base({ pendingRetryStatus: "retry" })]);
  assert.ok(pending.rows[0].issues.some(issue => issue.includes("pending or retry status")));
  const noNotice = previewRecurringScheduleImport("org-test", [base({ providerNotificationEvidence: "", providerNotificationLeadDays: 2 })]);
  assert.equal(noNotice.readyForManagerApproval, false);
  assert.ok(noNotice.rows[0].issues.some(issue => issue.includes("GoCardless notification lead time")));
  const wrongStripeRoute = previewRecurringScheduleImport("org-test", [base({ provider: "stripe", stripeMerchantEntity: "madhouse_products_services", merchantAccount: "acct_synthetic123", providerCustomerReference: "cus_legacy", providerSubscriptionReference: "sub_legacy", mandateOrPaymentMethodReference: "pm_legacy" })]);
  assert.ok(wrongStripeRoute.rows[0].issues.some(issue => issue.includes("Franchise account")));
  const noAuthority = previewRecurringScheduleImport("org-test", [base({ provider: "stripe", stripeMerchantEntity: "madhouse_franchise", merchantAccount: "acct_synthetic123", providerCustomerReference: "cus_legacy", providerSubscriptionReference: "sub_legacy", mandateOrPaymentMethodReference: "pm_legacy", stripeAuthorityState: "unknown" })]);
  assert.ok(noAuthority.rows[0].issues.some(issue => issue.includes("completed fresh authorization")));
  const authStillRequired = previewRecurringScheduleImport("org-test", [base({ provider: "stripe", stripeMerchantEntity: "madhouse_franchise", merchantAccount: "acct_synthetic123", providerCustomerReference: "cus_legacy", providerSubscriptionReference: "sub_legacy", mandateOrPaymentMethodReference: "pm_legacy", stripeAuthorityState: "reauthorisation_required" })]);
  assert.ok(authStillRequired.rows[0].issues.some(issue => issue.includes("completed fresh authorization")));
});

test("handover remains blocked until the cutoff, approval, reconciliation and suspension are verified", () => {
  const preview = previewRecurringScheduleImport("org-test", [base()]);
  const evidence = { currentSchedulingOwner: "Club Manager", confirmedExternalCutoffAt: null, verifiedScheduleFingerprint: null,
    pendingProviderPaymentsReviewed: false, finalCollectionReconciliationEvidence: null, managerApprovalUserId: null,
    emergencySuspensionTested: false, emergencySuspended: false, firstCollectionVerified: false };
  const blocked = handoverReadiness(evidence, preview);
  assert.equal(blocked.collectionActivationAllowed, false);
  assert.ok(blocked.blockers.length >= 5);
  const beforeCutoff = handoverReadiness({ ...evidence, confirmedExternalCutoffAt: "2999-12-01T00:00:00Z" }, preview);
  assert.ok(beforeCutoff.blockers.includes("Club Manager cutoff has not elapsed."));
  const ready = handoverReadiness({ ...evidence, confirmedExternalCutoffAt: "2026-12-01T00:00:00Z", verifiedScheduleFingerprint: preview.fingerprint,
    pendingProviderPaymentsReviewed: true, finalCollectionReconciliationEvidence: "synthetic final reconciliation evidence",
    managerApprovalUserId: "manager-test", emergencySuspensionTested: true }, preview);
  assert.equal(ready.ready, true);
  assert.equal(ready.materializationAllowed, true);
  assert.equal(ready.collectionActivationAllowed, false);
  assert.deepEqual(ready.blockers, []);
  const suspended = handoverReadiness({ ...evidence, confirmedExternalCutoffAt: "2026-12-01T00:00:00Z", verifiedScheduleFingerprint: preview.fingerprint,
    pendingProviderPaymentsReviewed: true, finalCollectionReconciliationEvidence: "synthetic final reconciliation evidence",
    managerApprovalUserId: "manager-test", emergencySuspensionTested: true, emergencySuspended: true }, preview);
  assert.equal(suspended.materializationAllowed, false);
  assert.ok(suspended.blockers.some(blocker => blocker.includes("Emergency suspension is active")));
});

test("staging SQL is additive, auditable, manager-authorised and cannot activate a collection", () => {
  const sql = readFileSync("supabase/migrations/2026-12-04-madhouse-recurring-schedule-handover.sql", "utf8");
  assert.match(sql, /unique \(organisation_id, source_fingerprint\)/i);
  assert.match(sql, /club_capability_allowed\(p_organisation_id,auth\.uid\(\),'memberships\.manage'\)/);
  assert.match(sql, /membership_schedule_import_staged/);
  assert.match(sql, /membership_schedule_import_approved/);
  assert.match(sql, /membership_collection_handover_recorded/);
  assert.match(sql, /membership_collections_emergency_suspended/);
  assert.match(sql, /club_claim_due_gocardless_collections[\s\S]*interval '10 days'/);
  assert.match(sql, /club_flag_gocardless_charge_date_mismatch/);
  assert.match(sql, /create trigger club_membership_collection_emergency_suspension/);
  assert.match(sql, /activation_changed',false/);
  assert.doesNotMatch(sql, /insert into public\.club_membership_billing_(arrangements|obligations)/i);
  assert.doesNotMatch(sql, /stripe\.subscriptions|\/payments|createGoCardlessPayment/i);
});

test("collection safety excludes external schedules, rechecks suspensions, preserves revisions, and holds review exclusions", () => {
  const sql = readFileSync("supabase/migrations/2026-12-05-madhouse-collection-submission-safety.sql", "utf8");
  assert.match(sql, /a\.collection_control='r12'/);
  assert.match(sql, /club_authorize_gocardless_collection_submission/);
  assert.match(sql, /emergency_suspended_at is not null/);
  assert.match(sql, /collection_claimed_by=null/);
  assert.match(sql, /drop constraint if exists club_membership_schedule_import_rows_organisation_id_source_schedule_reference_key/);
  assert.match(sql, /jsonb_array_length\(review_exclusions\)>0/);
  assert.match(sql, /security definer set search_path=pg_catalog,public/);
});

test("schedule materialization is explicit, idempotent, audited, external-only, and safely reversible", () => {
  const sql = readFileSync("supabase/migrations/2027-03-06-membership-schedule-materialization.sql", "utf8");
  const materialize = sql.slice(sql.indexOf("create or replace function public.club_materialize_membership_schedule_row"), sql.indexOf("create or replace function public.club_reverse_membership_schedule_materialization"));
  const reverse = sql.slice(sql.indexOf("create or replace function public.club_reverse_membership_schedule_materialization"));
  assert.match(materialize, /club_capability_allowed\(p_organisation_id,auth\.uid\(\),'memberships\.manage'\)/);
  assert.match(materialize, /final_collection_reconciliation_evidence/);
  assert.match(materialize, /case when jsonb_typeof\(schedule->'pendingProviderPaymentReferences'\)='array'/);
  assert.match(materialize, /pendingRetryStatus/);
  assert.match(materialize, /providerNotificationRequirement/);
  assert.match(materialize, /member reference must resolve to one authoritative imported membership/i);
  assert.match(materialize, /membership reference does not resolve to the authoritative imported membership/i);
  assert.match(materialize, /payer reference must resolve to one authoritative imported customer/i);
  assert.match(materialize, /native R12 arrangements are preserved/i);
  assert.match(materialize, /p_stripe_transferable_authority_confirmed/);
  assert.match(materialize, /collection_control,\s*schedule_source/);
  assert.match(materialize, /'blocked','external','imported_contract'/);
  assert.match(materialize, /on conflict|already_materialized/);
  assert.match(materialize, /provider_notice_due_at/);
  assert.match(materialize, /membership_schedule_materialized/);
  assert.match(sql, /pg_advisory_xact_lock\(hashtextextended\(p_organisation_id::text,0\)\)/);
  assert.match(sql, /in_flight_payments_requiring_reconciliation/);
  assert.match(sql, /club_resume_membership_collections/);
  assert.match(sql, /Submitted or in-flight provider payments must be reconciled before resumption/);
  assert.match(sql, /arrangements_remain_blocked/);
  assert.doesNotMatch(materialize, /stripe\.subscriptions|createGoCardlessPayment|fetch\(/i);
  assert.match(reverse, /collection_claimed_at is not null/);
  assert.match(reverse, /club_provider_financial_transactions/);
  assert.match(reverse, /membership_schedule_materialization_reversed/);
  assert.doesNotMatch(reverse, /delete from public\.club_membership_billing_(arrangements|obligations)/i);
  const actions = readFileSync("app/club/membership-billing/handover/actions.ts", "utf8");
  assert.match(actions, /club_materialize_membership_schedule_row/);
  assert.match(actions, /club_reverse_membership_schedule_materialization/);
  assert.match(actions, /club_record_membership_collection_handover_reconciled/);
  assert.match(actions, /club_resume_membership_collections/);
});
