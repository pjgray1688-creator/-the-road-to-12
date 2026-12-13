import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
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

test("Production release manifest includes the Connect-origin webhook correction as application code", () => {
  const manifest = readFileSync("supabase/deployment/2026-12-03-madhouse-final-release-manifest.md", "utf8");
  assert.match(manifest, /Required Production application correction: Club Manager Stripe Connect events/);
  assert.match(manifest, /lib\/stripe-external-origin\.ts/);
  assert.match(manifest, /does not authorize a Production deployment/);
});
