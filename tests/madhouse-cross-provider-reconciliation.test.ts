import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { normalizeGoCardlessPaymentSnapshotResult } from "../lib/gocardless-account-reconciliation";
import { decideMembershipPaymentCoverage, paidThroughAfter } from "../lib/membership-payment-coverage";

const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8");
const migration = read("../supabase/migrations/2027-04-07-madhouse-cross-provider-legacy-reconciliation.sql");
const worker = read("../app/api/internal/gocardless-legacy-payment-reconciliation/route.ts");
const webhook = read("../app/api/webhooks/gocardless/route.ts");

test("mandate-owned legacy payments reconcile without a subscription reference", () => {
  const mandate = { id: "MD123456", status: "active", customerId: "CU123456", mandateId: null, subscriptionId: null, amountMinor: null, currency: null, chargeDate: null };
  const payment = { id: "PM123456", status: "paid_out", customerId: "CU123456", mandateId: "MD123456", subscriptionId: null, amountMinor: 2700, currency: "GBP", chargeDate: "2026-12-22" };
  const normalized = normalizeGoCardlessPaymentSnapshotResult("rotherham", payment, [mandate]);
  assert.equal(normalized.failure, null);
  assert.equal(normalized.snapshot?.subscriptionReference, null);
  assert.equal(normalized.snapshot?.mandateReference, "MD123456");
});

test("membership coverage requires a verified recurring contract and keeps the later paid-through date", () => {
  const candidates = [
    { membershipId: "standard", customerId: "member", billing: "recurring", lifetime: false, status: "expired", verifiedRecurringAmountMinor: 2700, verifiedCurrency: "GBP", verifiedFrequency: "monthly" as const, verifiedIdentity: true, verifiedBilling: true, directHolderMatch: true, responsiblePayerMatch: false },
    { membershipId: "retail", customerId: "member", billing: "one_off", lifetime: false, status: "active", verifiedRecurringAmountMinor: 2700, verifiedCurrency: "GBP", verifiedFrequency: null, verifiedIdentity: true, verifiedBilling: true, directHolderMatch: true, responsiblePayerMatch: false },
  ];
  const result = decideMembershipPaymentCoverage({ provider: "gocardless", accountKey: "rotherham", providerStatus: "paid_out", amountMinor: 2700, currency: "GBP", verifiedCustomer: true, verifiedRecurringPurpose: true, periodStart: "2026-12-22T12:00:00Z", periodEnd: "2027-01-22T12:00:00Z" }, candidates);
  assert.equal(result.eligible, true);
  if (result.eligible) assert.equal(result.membershipId, "standard");
  assert.equal(paidThroughAfter("2027-02-22T00:00:00Z", "2027-01-22T00:00:00Z"), "2027-02-22T00:00:00Z");
});

test("ambiguous membership identities and already-covered payment periods remain unallocated", () => {
  const base = { customerId: "member", billing: "recurring", lifetime: false, status: "active", verifiedRecurringAmountMinor: 6000, verifiedCurrency: "GBP", verifiedFrequency: "monthly" as const, verifiedIdentity: true, verifiedBilling: true, directHolderMatch: true, responsiblePayerMatch: false };
  const result = decideMembershipPaymentCoverage({ provider: "stripe", accountKey: "madhouse_franchise", providerStatus: "succeeded", eventKind: "payment", amountMinor: 6000, currency: "GBP", verifiedCustomer: true, verifiedRecurringPurpose: true, periodStart: "2026-12-22T12:00:00Z", periodEnd: "2027-01-22T12:00:00Z" }, [{ ...base, membershipId: "family-a" }, { ...base, membershipId: "family-b" }]);
  assert.equal(result.eligible, false);
  if (!result.eligible) assert.equal(result.reason, "multiple_memberships_need_manager_match");
});

test("scheduled recovery reads both venue accounts and SQL enforces account, period and user-holder evidence", () => {
  for (const account of ["rotherham", "carlton"]) assert.ok(worker.includes(`"${account}"`));
  assert.match(webhook, /club_reconcile_gocardless_legacy_payment_v2/);
  assert.match(migration, /provider_subscription_reference is null and tx\.provider_mandate_reference is null/);
  assert.match(migration, /club_madhouse_imported_recurring_terms/);
  assert.match(migration, /multiple_successful_payments_in_one_billing_period/);
  assert.match(migration, /billing_period_already_covered_or_overlapping/);
  assert.match(migration, /ir\.matched_user_id/);
  assert.match(migration, /club_membership_holders holder/);
  assert.match(migration, /refunded.*charged_back.*failed.*cancelled/);
});
