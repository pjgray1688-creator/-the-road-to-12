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

test("live projection restores the six Carlton renewals while preserving cancellation and pass expiry", () => {
  const names = ["Josh Robinson", "Dav Richard", "Kyle Pearson", "Michael Burgess-Hall", "Robert Orton", "Sarah Mills"];
  const cases = names.map(name => ({ name, sourceStatus: "active", staleEnd: "2026-12-20T00:00:00Z", projectedAccess: true }));
  for (const member of cases) {
    assert.equal(clubDirectoryMembershipStatus(member.sourceStatus, member.staleEnd, new Date("2026-12-28T00:00:00Z"), false, false, member.projectedAccess), "active", member.name);
  }
  assert.equal(clubDirectoryMembershipStatus("expired", "2026-12-20T00:00:00Z", new Date("2026-12-28T00:00:00Z"), false, false, true), "active");
  assert.equal(clubDirectoryMembershipStatus("cancelled", "2026-12-20T00:00:00Z", new Date("2026-12-28T00:00:00Z"), false, false, true), "cancelled");
  assert.equal(clubDirectoryMembershipStatus("active", "2026-12-27T00:00:00Z", new Date("2026-12-28T00:00:00Z"), false, false, false), "expired");
  assert.equal(clubDirectoryMembershipStatus("active", "2026-12-20T00:00:00Z", new Date("2026-12-28T00:00:00Z"), false, false, true), "active");
  assert.equal(clubDirectoryMembershipStatus("active", "2026-12-20T00:00:00Z", new Date("2026-12-28T00:00:00Z"), true, false, true), "lifetime");
  const due = new Set(["josh"]);
  assert.equal(clubMembershipStatusMatches("active", "lapsed", "josh", due, undefined, noUsers, noUsers, noUsers, true), true);
  const pendingRenewal = clubDirectoryMembershipStatus("active", "2026-12-27T00:00:00Z", new Date("2026-12-29T00:00:00Z"), false, false, true);
  assert.equal(pendingRenewal, "active");
  assert.equal(clubMembershipStatusMatches(pendingRenewal, "lapsed", "pending-renewal", noUsers), false);
  const failedInGrace = clubDirectoryMembershipStatus("active", "2026-12-20T00:00:00Z", new Date("2026-12-28T00:00:00Z"), false, true, true);
  assert.equal(failedInGrace, "active");
  assert.equal(clubMembershipStatusMatches(failedInGrace, "lapsed", "failed-in-grace", new Set(["failed-in-grace"]), undefined, noUsers, new Set(["failed-in-grace"])), true);
  assert.equal(clubMembershipStatusMatches("expired", "active", "former-pass", noUsers, "former-pass", noUsers, noUsers, noUsers, false), false);
  assert.equal(clubMembershipStatusMatches("active", "active", "current-pass", noUsers, "current-pass", noUsers, noUsers, noUsers, true), true);
});

test("Madhouse Finance and directory population payload keeps shared holders, passes and distinct access holders separate", async () => {
  const { parseClubFinanceMemberCounts } = await import("../lib/glow-zone-finance");
  const counts = parseClubFinanceMemberCounts({
    as_of: "2026-12-28T12:00:00Z", active_members: 255, active_day_passes: 0, active_week_passes: 1,
    active_access_holders: 256, unassigned_members: 4, conflicting_home_locations: 0,
    locations: [
      { id: "rotherham", name: "Rotherham", active_members: 126, active_day_passes: 0, active_week_passes: 0, active_access_holders: 126 },
      { id: "carlton", name: "Carlton", active_members: 125, active_day_passes: 0, active_week_passes: 1, active_access_holders: 126 },
    ],
  });
  assert.equal(counts?.activeMembers, 255);
  assert.equal(counts?.activeDayPasses, 0);
  assert.equal(counts?.activeWeekPasses, 1);
  assert.equal(counts?.activeAccessHolders, 256);
  assert.equal(counts?.locations[1]?.activeAccessHolders, 126);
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
