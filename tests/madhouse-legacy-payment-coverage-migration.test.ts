import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import test from "node:test";

const migration = fileURLToPath(new URL("../supabase/migrations/2027-03-31-madhouse-legacy-payment-coverage-allocation.sql", import.meta.url));
const sql = readFileSync(migration, "utf8");

test("legacy coverage SQL requires reviewed identity, exact amount, recurring contract and provider-specific evidence", () => {
  for (const marker of [
    "person_identity_state='verified'", "billing_evidence_state='verified'",
    "review.verified_recurring_amount_minor=tx.amount_minor", "product.kind='membership'",
    "product.billing='recurring'", "not product.is_lifetime", "tx.provider_status<>'paid_out'",
    "p_provider_evidence->>'billing_reason'<>'subscription_cycle'", "tx.r12_duplicate",
    "m0.status in ('active','expired')", "membership_row.end_requested_at",
  ]) assert.ok(sql.includes(marker), `expected protected eligibility check: ${marker}`);
});

test("validity only moves forward, household grants refresh together and provider reversals are audited", () => {
  assert.match(sql, /greatest\(coalesce\(membership_row\.ends_at,membership_row\.starts_at\),p_coverage_end_at\)/);
  assert.match(sql, /update public\.club_entitlement_grants set ends_at=ends_after\s+where membership_id=membership_row\.id/);
  assert.match(sql, /refund_total>=original\.amount_minor/);
  assert.match(sql, /provider_dispute_lost/);
  assert.match(sql, /club_membership_legacy_payment_coverage_audit/);
  assert.match(sql, /club_legacy_coverage_audit_append_only/);
});

test("ambiguous payment history is retained in a manager review queue and never auto-assigned", () => {
  assert.match(sql, /multiple_memberships_need_manager_match/);
  assert.match(sql, /club_membership_legacy_payment_coverage_review/);
  assert.match(sql, /candidate_membership_ids/);
  assert.match(sql, /p_membership_id is null/);
});

test("signed GoCardless events update only the exact imported charge and ignore stale status events", () => {
  assert.match(sql, /club_reconcile_gocardless_legacy_membership_webhook/);
  assert.match(sql, /signed_event_does_not_match_imported_provider_payment/);
  assert.match(sql, /stale_provider_event_ignored/);
  assert.match(sql, /payment_not_yet_imported/);
});

test("signed Stripe recurring invoice events allocate only exact imported payments from either merchant", () => {
  assert.match(sql, /club_reconcile_stripe_legacy_membership_webhook/);
  assert.match(sql, /coalesce\(p_account_key,''\) not in \('madhouse_franchise','madhouse_products_services'\)/);
  assert.match(sql, /p_billing_reason<>'subscription_cycle'/);
  assert.match(sql, /invoice_maps_to_multiple_financial_transactions/);
  assert.match(sql, /Signed verified provider webhook:/);
});

