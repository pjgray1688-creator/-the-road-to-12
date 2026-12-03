import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { handoverReadiness, parseRecurringScheduleCsv, previewRecurringScheduleImport, type RecurringScheduleRow } from "../lib/recurring-schedule-import";

const base = (patch: Partial<RecurringScheduleRow> = {}): RecurringScheduleRow => ({
  sourceScheduleId: "CM-001", organisationId: "org-test", venue: "Rotherham", memberReference: "member-test",
  payerReference: "payer-test", membershipReference: "membership-test", productReference: "product-test",
  provider: "gocardless", merchantAccount: "rotherham-test-account", mandateOrPaymentMethodReference: "MDTEST1",
  amountMinor: 4200, currency: "GBP", cadence: "monthly", lastSuccessfulPayment: "2099-01-01",
  nextVerifiedCollection: "2099-02-01", pendingProviderPaymentReferences: [], outstandingObligationReferences: [],
  instruction: "active", collectionAuthorityEvidence: "evidence://synthetic-authority", consentEvidence: "evidence://synthetic-consent",
  stripeMigrationOrReauthorisationEvidence: "evidence://synthetic-stripe-authorisation",
  schedulingOwner: "Club Manager", ...patch,
});

test("schedule preview accepts explicit verified synthetic schedules without making rows actionable", () => {
  const preview = previewRecurringScheduleImport("org-test", [base()]);
  assert.equal(preview.readyForManagerApproval, true);
  assert.equal(preview.rows[0].actionable, false);
});

test("CSV import preserves provider references and pending-payment exclusions", () => {
  const csv = [
    "sourceScheduleId,organisationId,venue,memberReference,payerReference,membershipReference,productReference,provider,merchantAccount,mandateOrPaymentMethodReference,amountMinor,currency,cadence,lastSuccessfulPayment,nextVerifiedCollection,pendingProviderPaymentReferences,outstandingObligationReferences,instruction,collectionAuthorityEvidence,consentEvidence,stripeMigrationOrReauthorisationEvidence,schedulingOwner",
    "CM-002,org-test,Carlton,member-2,payer-2,membership-2,product-2,gocardless,carlton-test,MDTEST2,4200,GBP,monthly,2099-01-01,2099-02-01,PMTEST2,,active,synthetic-authority,synthetic-consent,,Club Manager",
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
  const stripe = previewRecurringScheduleImport("org-test", [base({ provider: "stripe", merchantAccount: "unknown-merchant", mandateOrPaymentMethodReference: "cus_legacy" })]);
  assert.equal(stripe.readyForManagerApproval, true);
  assert.equal(stripe.rows[0].actionable, false);
});

test("handover remains blocked until the cutoff, approval, reconciliation and suspension are verified", () => {
  const preview = previewRecurringScheduleImport("org-test", [base()]);
  const evidence = { currentSchedulingOwner: "Club Manager", confirmedExternalCutoffAt: null, verifiedScheduleFingerprint: null,
    pendingProviderPaymentsReviewed: false, managerApprovalUserId: null, emergencySuspensionTested: false, firstCollectionVerified: false };
  const blocked = handoverReadiness(evidence, preview);
  assert.equal(blocked.collectionActivationAllowed, false);
  assert.ok(blocked.blockers.length >= 5);
  const ready = handoverReadiness({ ...evidence, confirmedExternalCutoffAt: "2026-12-01T00:00:00Z", verifiedScheduleFingerprint: preview.fingerprint,
    pendingProviderPaymentsReviewed: true, managerApprovalUserId: "manager-test", emergencySuspensionTested: true }, preview);
  assert.equal(ready.collectionActivationAllowed, false);
  assert.match(ready.blockers.join(" "), /not yet connected to verified billing arrangements and future payment obligations/);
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
