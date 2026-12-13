import test from "node:test";
import assert from "node:assert/strict";
import { madhouseJoinPaymentLabel } from "../lib/madhouse-payment-state";

test("joining labels describe a required checkout instead of claiming card payments are unavailable", () => {
  assert.equal(madhouseJoinPaymentLabel("unavailable", { status: "payment_required", payment_state: "unavailable" }), "Payment required");
});

test("joining labels prefer a confirmed canonical payment state over stale pending details", () => {
  assert.equal(madhouseJoinPaymentLabel("pending", { status: "active", payment_state: "confirmed" }), "Confirmed");
  assert.equal(madhouseJoinPaymentLabel("unavailable", { status: "completed", payment_state: "confirmed" }), "Confirmed");
});

test("pending checkout is presented as processing, with real failure kept visible", () => {
  assert.equal(madhouseJoinPaymentLabel("pending", { status: "payment_pending", payment_state: "pending" }), "Processing");
  assert.equal(madhouseJoinPaymentLabel("failed", { status: "payment_failed", payment_state: "failed" }), "Needs attention");
  assert.equal(madhouseJoinPaymentLabel("unavailable", { status: "payment_failed", payment_state: "failed" }), "Needs attention");
});
