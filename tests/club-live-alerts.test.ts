import test from "node:test";
import assert from "node:assert/strict";
import { liveAlerts } from "../lib/club-live-alerts";

const now = Date.parse("2026-12-27T12:00:00Z");

test("live dashboard alerts show current grace, expired grace, payment review, and only the newest seven-day registrations", () => {
  const data = liveAlerts({
    new_customers: [
      { customer_id: "newer", created_at: "2026-12-27T10:00:00Z" },
      { customer_id: "older", created_at: "2026-12-22T10:00:00Z" },
      { customer_id: "stale", created_at: "2026-12-19T10:00:00Z" },
      { customer_id: "future", created_at: "2026-12-28T10:00:00Z" },
    ],
    failed_payments: [
      { membership_id: "grace", state: "grace", next_due_at: "2026-12-24T12:00:00Z", grace_expires_at: "2026-12-31T12:00:00Z" },
      { membership_id: "expired", state: "grace", next_due_at: "2026-12-18T12:00:00Z", grace_expires_at: "2026-12-25T12:00:00Z" },
      { membership_id: "overdue", state: "overdue", next_due_at: "2026-12-26T12:00:00Z" },
      { membership_id: "review", state: "failed", next_due_at: "2026-12-26T12:00:00Z" },
      { membership_id: "upcoming", state: "grace", next_due_at: "2026-12-28T12:00:00Z" },
    ],
  }, now);

  assert.deepEqual((data.new_customers as Array<{ customer_id: string }>).map(row => row.customer_id), ["newer", "older"]);
  assert.deepEqual((data.in_grace as Array<{ membership_id: string }>).map(row => row.membership_id), ["grace"]);
  assert.deepEqual((data.grace_expired as Array<{ membership_id: string }>).map(row => row.membership_id), ["expired", "overdue"]);
  assert.deepEqual((data.payment_review as Array<{ membership_id: string }>).map(row => row.membership_id), ["review"]);
});

test("duplicate obligations for a membership surface only its earliest due period", () => {
  const data = liveAlerts({ failed_payments: [
    { membership_id: "member", state: "overdue", next_due_at: "2026-12-20T12:00:00Z" },
    { membership_id: "member", state: "grace", next_due_at: "2026-12-25T12:00:00Z" },
  ] }, now);
  assert.equal((data.grace_expired as Array<{ next_due_at: string }>)[0]?.next_due_at, "2026-12-20T12:00:00Z");
  assert.equal((data.in_grace as unknown[]).length, 0);
});
