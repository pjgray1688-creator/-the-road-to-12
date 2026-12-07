import assert from "node:assert/strict";
import test from "node:test";
import { isExternallyManagedStripePayment } from "../lib/stripe-external-origin";

const paymentIntentEvent = (type: string, object: Record<string, unknown> = {}) => ({
  type,
  data: { object: { id: "pi_test123", application: "ca_test123", application_fee_amount: 125, ...object } },
});

test("acknowledges signed Club Manager Connect payment success, failure, and processing events", () => {
  for (const type of ["payment_intent.succeeded", "payment_intent.payment_failed", "payment_intent.processing"]) {
    assert.equal(isExternallyManagedStripePayment(paymentIntentEvent(type)), true);
  }
});

test("does not classify ordinary R12 payments or unrelated event types as external", () => {
  assert.equal(isExternallyManagedStripePayment(paymentIntentEvent("payment_intent.payment_failed", { application: null })), false);
  assert.equal(isExternallyManagedStripePayment(paymentIntentEvent("payment_intent.payment_failed", { application_fee_amount: null })), false);
  assert.equal(isExternallyManagedStripePayment(paymentIntentEvent("payment_intent.payment_failed", { application_fee_amount: 0 })), false);
  assert.equal(isExternallyManagedStripePayment(paymentIntentEvent("invoice.paid")), false);
});
