import assert from "node:assert/strict";
import test from "node:test";
import { decideMembershipPaymentCoverage, nextMembershipBillingDate, paidThroughAfter, type MembershipCoverageCandidate, type MembershipCoverageEvidence } from "@/lib/membership-payment-coverage";

const candidate = (overrides: Partial<MembershipCoverageCandidate> = {}): MembershipCoverageCandidate => ({
  membershipId: "membership-1", customerId: "customer-1", billing: "recurring", lifetime: false,
  status: "active", verifiedRecurringAmountMinor: 2700, verifiedCurrency: "GBP", verifiedFrequency: "monthly",
  verifiedIdentity: true, verifiedBilling: true, directHolderMatch: true, responsiblePayerMatch: false, ...overrides,
});
const gc = (overrides: Partial<MembershipCoverageEvidence> = {}): MembershipCoverageEvidence => ({
  provider: "gocardless", accountKey: "rotherham", providerStatus: "paid_out", amountMinor: 2700, currency: "GBP",
  verifiedCustomer: true, verifiedRecurringPurpose: true, periodStart: "2026-12-02T00:00:00.000Z",
  periodEnd: "2027-01-02T00:00:00.000Z", ...overrides,
});

test("recurring Stripe invoices and paid-out GoCardless payments can allocate exact verified membership periods", () => {
  const stripe = decideMembershipPaymentCoverage({ ...gc(), provider: "stripe", accountKey: "madhouse_products_services",
    providerStatus: "succeeded", eventKind: "payment" }, [candidate()]);
  const directDebit = decideMembershipPaymentCoverage(gc(), [candidate()]);
  assert.equal(stripe.eligible, true);
  assert.equal(directDebit.eligible, true);
});

test("shop, pass, failed, duplicate, refunded, disputed, wrong-amount and unverified payments never allocate", () => {
  const rejected = [
    decideMembershipPaymentCoverage({ ...gc(), provider: "stripe", accountKey: "madhouse_products_services", providerStatus: "succeeded", eventKind: "payment", verifiedRecurringPurpose: false }, [candidate()]),
    decideMembershipPaymentCoverage({ ...gc(), provider: "stripe", accountKey: "madhouse_franchise", providerStatus: "succeeded", eventKind: "payment", duplicate: true }, [candidate()]),
    decideMembershipPaymentCoverage(gc({ providerStatus: "confirmed" }), [candidate()]),
    decideMembershipPaymentCoverage(gc({ refundedOrDisputed: true }), [candidate()]),
    decideMembershipPaymentCoverage(gc({ amountMinor: 500 }), [candidate()]),
    decideMembershipPaymentCoverage(gc({ verifiedCustomer: false }), [candidate()]),
    decideMembershipPaymentCoverage(gc(), [candidate({ billing: "one_off" })]),
    decideMembershipPaymentCoverage(gc(), [candidate({ lifetime: true })]),
  ];
  assert.ok(rejected.every(result => !result.eligible));
});

test("ambiguous member histories are surfaced for manager matching; direct or verified household payer matches remain eligible", () => {
  assert.equal(decideMembershipPaymentCoverage(gc(), [candidate(), candidate({ membershipId: "membership-2" })]).eligible, false);
  const selected = decideMembershipPaymentCoverage(gc(), [candidate(), candidate({ membershipId: "membership-2" })], "membership-2");
  assert.equal(selected.eligible, true);
  const household = decideMembershipPaymentCoverage(gc(), [candidate({ directHolderMatch: false, responsiblePayerMatch: true })]);
  assert.equal(household.eligible, true);
});

test("GoCardless scheduled charge dates generate calendar-safe period boundaries", () => {
  assert.equal(nextMembershipBillingDate("2026-01-31", "monthly"), "2026-02-28");
  assert.equal(nextMembershipBillingDate("2026-12-02", "monthly"), "2027-01-02");
  assert.equal(nextMembershipBillingDate("2026-12-02", "weekly"), "2026-12-09");
  assert.equal(nextMembershipBillingDate("2026-12-02", "other"), null);
});

test("older imported periods cannot shorten current or manually corrected validity", () => {
  assert.equal(paidThroughAfter("2027-01-01T00:00:00.000Z", "2026-12-02T00:00:00.000Z"), "2027-01-01T00:00:00.000Z");
  assert.equal(paidThroughAfter(null, "2027-01-02T00:00:00.000Z"), "2027-01-02T00:00:00.000Z");
});
