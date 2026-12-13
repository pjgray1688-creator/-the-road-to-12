import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { isExternallyManagedStripePayment } from "../lib/stripe-external-origin";

const validExternalEvent = (type: string, object: Record<string, unknown> = {}) => ({
  type,
  data: { object: { id: "pi_123abc", application: "ca_123abc", application_fee_amount: 125, ...object } },
});

test("only signed Connect PaymentIntent states with a valid application fee are classified as external", () => {
  for (const type of ["payment_intent.payment_failed", "payment_intent.succeeded", "payment_intent.processing"]) {
    assert.equal(isExternallyManagedStripePayment(validExternalEvent(type)), true);
  }
  assert.equal(isExternallyManagedStripePayment(validExternalEvent("payment_intent.payment_failed", { application: null })), false);
  assert.equal(isExternallyManagedStripePayment(validExternalEvent("payment_intent.payment_failed", { application_fee_amount: 0 })), false);
  assert.equal(isExternallyManagedStripePayment(validExternalEvent("payment_intent.payment_failed", { id: "ch_123abc" })), false);
  assert.equal(isExternallyManagedStripePayment(validExternalEvent("invoice.payment_failed")), false);
});

test("all non-mutating webhook acknowledgements require durable event classification", () => {
  const franchise = readFileSync("app/api/webhooks/stripe/route.ts", "utf8");
  const classes = readFileSync("app/api/webhooks/stripe/classes/route.ts", "utf8");
  const commerce = readFileSync("app/api/webhooks/stripe/products-services/route.ts", "utf8");
  const migration = readFileSync("supabase/migrations/2026-12-13-stripe-webhook-classification-ledger.sql", "utf8");

  assert.match(franchise, /isExternallyManagedStripePayment/);
  assert.match(franchise, /club_record_stripe_webhook_classification/);
  assert.match(franchise, /if \(error\)\s*\{[\s\S]*return NextResponse\.json\([\s\S]*status: 500/);
  assert.match(classes, /club_record_stripe_webhook_classification/);
  assert.match(classes, /non_class_event/);
  assert.match(commerce, /error\.code === "42501" && kind === "checkout_expired"/);
  assert.match(commerce, /club_record_stripe_webhook_classification/);
  assert.match(migration, /provider_event_key text not null unique/);
  assert.match(migration, /auth\.role\(\) is distinct from 'service_role'/);
  assert.match(migration, /revoke all on function public\.club_record_stripe_webhook_classification[\s\S]*from public,anon,authenticated/);
  assert.doesNotMatch(migration, /update public\.(club_payment_attempts|club_memberships|club_orders|club_payments)/i);
});

test("class webhook keeps incomplete class metadata retryable instead of recording it as unrelated", () => {
  const classes = readFileSync("app/api/webhooks/stripe/classes/route.ts", "utf8");
  assert.match(classes, /hasPartialClassReference/);
  assert.match(classes, /Class checkout metadata is incomplete/);
  assert.match(classes, /Class webhook non-class event classification failed/);
});
