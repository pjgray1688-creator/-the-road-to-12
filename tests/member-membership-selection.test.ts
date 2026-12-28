import assert from "node:assert/strict";
import test from "node:test";
import { memberMembershipDisplayStatus, selectMemberMembership, type MembershipSelectionCandidate } from "../lib/member-membership-selection";

const membership = (id: string, status: string, startsAt: string, endsAt?: string): MembershipSelectionCandidate => ({ id, productId: id, status, startsAt, ...(endsAt ? { endsAt } : {}) });

test("current eligible contract takes priority over later-starting expired history", () => {
  const now = new Date("2026-12-20T12:00:00Z");
  const currentCouples = membership("current-couples", "active", "2026-06-01T00:00:00Z", "2026-12-27T00:00:00Z");
  const expiredHistorical = membership("historical-standard", "active", "2026-10-01T00:00:00Z", "2026-11-26T00:00:00Z");
  assert.equal(selectMemberMembership([expiredHistorical, currentCouples], now)?.id, "current-couples");
});

test("current coverage ranks ahead of future, paused, expired and cancelled records", () => {
  const now = new Date("2026-12-20T12:00:00Z");
  const rows = [
    membership("cancelled", "cancelled", "2026-12-19T00:00:00Z"),
    membership("future", "active", "2027-01-01T00:00:00Z"),
    membership("expired", "active", "2026-09-01T00:00:00Z", "2026-11-30T00:00:00Z"),
    membership("valid-lifetime", "active", "2024-01-01T00:00:00Z"),
  ];
  assert.equal(selectMemberMembership(rows, now)?.id, "valid-lifetime");
});

test("an active status with expired dates is presented as expired when no current contract exists", () => {
  const now = new Date("2026-12-20T12:00:00Z");
  const row = membership("stale", "active", "2026-09-01T00:00:00Z", "2026-11-30T00:00:00Z");
  assert.equal(memberMembershipDisplayStatus(row, now), "expired");
});

test("verified access projection preserves the paid-through date while keeping bounded access active", () => {
  const now = new Date("2026-12-29T12:00:00Z");
  const recovered = membership("gocardless-retry", "active", "2026-10-29T00:00:00Z", "2026-12-28T00:00:00Z");
  assert.equal(memberMembershipDisplayStatus(recovered, now), "expired");
  assert.equal(memberMembershipDisplayStatus(recovered, now, true), "active");
  const other = membership("historical", "active", "2026-01-01T00:00:00Z", "2026-02-01T00:00:00Z");
  assert.equal(selectMemberMembership([other, recovered], now, "gocardless-retry")?.id, "gocardless-retry");
  assert.equal(recovered.endsAt, "2026-12-28T00:00:00Z");
});
