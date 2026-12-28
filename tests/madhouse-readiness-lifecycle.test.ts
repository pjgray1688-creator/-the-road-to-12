import test from "node:test";
import assert from "node:assert/strict";
import { clubDirectoryMembershipStatus, clubMembershipStatusMatches, matchesClubMemberDirectoryFilters } from "../lib/club-member-directory";
import { buildExistingMembershipObligationCheckoutBody } from "../lib/stripe-join-provider";
import { isActionableApparelOrder } from "../lib/club-order-operations";

const noUsers = new Set<string>();

test("directory follows bounded projected access without changing paid-through dates and keeps grace visible in Lapsed", () => {
  const arrearsUsers = new Set(["member-1", "member-2"]);
  const graceUsers = new Set(["member-1"]);
  assert.equal(clubDirectoryMembershipStatus("active", "2026-12-20T00:00:00Z", new Date("2026-12-28T00:00:00Z"), false, true), "active");
  assert.equal(clubDirectoryMembershipStatus("active", "2026-12-20T00:00:00Z", new Date("2026-12-28T00:00:00Z"), false, false, true), "active");
  assert.equal(clubDirectoryMembershipStatus("active", "2026-12-20T00:00:00Z", new Date("2026-12-28T00:00:00Z"), false, false, false), "expired");
  assert.equal(clubDirectoryMembershipStatus("cancelled", "2026-12-20T00:00:00Z", new Date("2026-12-28T00:00:00Z"), false, false, true), "cancelled");
  assert.equal(clubMembershipStatusMatches("active", "active", "member-1", arrearsUsers, undefined, noUsers, graceUsers), true);
  assert.equal(clubMembershipStatusMatches("active", "active", "member-2", arrearsUsers, undefined, noUsers, noUsers, noUsers, true), true);
  assert.equal(clubMembershipStatusMatches("active", "lapsed", "member-1", arrearsUsers, undefined, noUsers, graceUsers), true);
  assert.equal(clubMembershipStatusMatches("active", "lapsed", "member-2", arrearsUsers), true);
  assert.equal(clubMembershipStatusMatches("cancelled", "active", "member-3"), false);
});

test("directory payment method filter uses only its current confirmed category", () => {
  const row = { displayName: "Member", ref: "ABCD1234", customerId: "cust-1", paymentMethod: "cash" as const, imported: true };
  const base = { query: "", status: "all", access: "all", home: "all", plan: "all", arrearsUserIds: noUsers };
  assert.equal(matchesClubMemberDirectoryFilters(row, { ...base, paymentMethod: "cash" }), true);
  assert.equal(matchesClubMemberDirectoryFilters(row, { ...base, paymentMethod: "stripe" }), false);
  assert.equal(matchesClubMemberDirectoryFilters(row, { ...base, paymentMethod: "all" }), true);
});

test("apparel order queue separates paid fulfilment from cancelled, refunded and undelivered attempts", () => {
  assert.equal(isActionableApparelOrder({ order: { status: "paid" }, details: { fulfilment_status: "in_production" } }), true);
  assert.equal(isActionableApparelOrder({ order: { status: "paid" }, details: { fulfilment_status: "delivered" } }), false);
  assert.equal(isActionableApparelOrder({ order: { status: "cancelled" }, details: { fulfilment_status: "new_order" } }), false);
  assert.equal(isActionableApparelOrder({ order: { status: "pending_payment" }, details: { fulfilment_status: "new_order" } }), false);
});

test("Pay now checkout body binds the exact obligation and server-calculated amount to Madhouse Franchise metadata", () => {
  const body = buildExistingMembershipObligationCheckoutBody({ checkoutId: "flow-123", memberId: "customer-1", membershipId: "membership-1", obligationId: "obligation-1", customerEmail: "member@example.test", amountMinor: 2700, currency: "GBP", description: "Madhouse membership payment", successUrl: "https://app.r12.live/member-hub/profile?payment=recovery-pending", cancelUrl: "https://app.r12.live/member-hub/profile?payment=recovery-cancelled" });
  assert.equal(body.get("line_items[0][price_data][unit_amount]"), "2700");
  assert.equal(body.get("metadata[obligation_id]"), "obligation-1");
  assert.equal(body.get("payment_intent_data[metadata][merchant_entity]"), "madhouse_franchise");
  assert.equal(body.get("customer_creation"), "always");
  assert.throws(() => buildExistingMembershipObligationCheckoutBody({ checkoutId: "flow-123", memberId: "customer-1", membershipId: "membership-1", obligationId: "obligation-1", customerEmail: "member@example.test", amountMinor: 0, currency: "GBP", description: "Madhouse membership payment", successUrl: "https://app.r12.live/", cancelUrl: "https://app.r12.live/" }));
});
