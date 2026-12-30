import assert from "node:assert/strict";
import { test } from "node:test";
import { listActionableRecoveryObligations } from "../lib/member-recovery-obligations";

const now = Date.parse("2026-12-30T12:00:00.000Z");
const row = (id: string, state: string, due: string, amount_minor = 2700) => ({ id, state, next_due_at: due, amount_minor, currency: "GBP" });

test("Member dashboard recovery list includes overdue, failed, grace, and already-due obligations only", () => {
  const result = listActionableRecoveryObligations([
    row("overdue", "overdue", "2026-12-15T00:00:00Z"),
    row("failed", "failed", "2026-12-29T00:00:00Z"),
    row("grace", "grace", "2026-12-29T00:00:00Z"),
    row("due", "due", "2026-12-30T11:59:00Z"),
    row("future", "due", "2027-01-15T00:00:00Z"),
    row("pending", "payment_pending", "2026-12-29T00:00:00Z"),
    row("retry", "retry_scheduled", "2026-12-29T00:00:00Z"),
    row("paid", "paid", "2026-12-01T00:00:00Z"),
  ], now);
  assert.deepEqual(result.map((item) => item.id), ["overdue", "failed", "grace", "due"]);
  assert.equal(result[0].amount_minor, 2700);
  assert.equal(result[0].currency, "GBP");
});

test("invalid, zero-value, or malformed due records never produce a Pay Now entry", () => {
  assert.deepEqual(listActionableRecoveryObligations([
    row("zero", "overdue", "2026-12-01T00:00:00Z", 0),
    { id: "bad-date", state: "due", next_due_at: "not-a-date", amount_minor: 2700 },
    { id: 42, state: "failed", amount_minor: 2700 },
    null,
  ], now), []);
});
