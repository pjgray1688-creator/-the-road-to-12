import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { isExternallyManagedStripePayment, shouldClassifyExternalCommercePayment } from "../lib/stripe-external-origin";
import { isStripeCheckoutSessionId } from "../lib/stripe-session-id";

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

test("Connect PaymentIntent states classify externally only when R12 attempt metadata is absent", () => {
  for (const type of ["payment_intent.payment_failed", "payment_intent.succeeded", "payment_intent.processing"]) {
    assert.equal(shouldClassifyExternalCommercePayment(validExternalEvent(type)), true, `${type} without R12 metadata`);
    assert.equal(shouldClassifyExternalCommercePayment(validExternalEvent(type, {
      metadata: { payment_attempt_id: "a1b2c3d4-e5f6-4789-a012-3456789abcde" },
    })), false, `${type} with a valid R12 attempt`);
    assert.equal(shouldClassifyExternalCommercePayment(validExternalEvent(type, {
      metadata: { payment_attempt_id: "not-a-uuid" },
    })), false, `${type} with malformed R12 attempt metadata stays on ordinary validation`);
  }
  assert.equal(shouldClassifyExternalCommercePayment(validExternalEvent("payment_intent.payment_failed", {
    application: null,
    metadata: {},
  })), false);
  assert.equal(shouldClassifyExternalCommercePayment(validExternalEvent("payment_intent.payment_failed", {
    application_fee_amount: null,
    metadata: {},
  })), false);
  assert.equal(shouldClassifyExternalCommercePayment(validExternalEvent("payment_intent.payment_failed", {
    metadata: "malformed",
  })), false);
  assert.equal(shouldClassifyExternalCommercePayment(validExternalEvent("payment_intent.payment_failed", {
    metadata: [],
  })), false);
});

test("Stripe Checkout Session validation accepts realistic test and live IDs only", () => {
  assert.equal(isStripeCheckoutSessionId("cs_test_a1b2C3d4E5f6G7h8I9j0K1l2"), true);
  assert.equal(isStripeCheckoutSessionId("cs_live_a1b2C3d4E5f6G7h8I9j0K1l2"), true);
  assert.equal(isStripeCheckoutSessionId("cs_a1b2C3d4E5f6"), false);
  assert.equal(isStripeCheckoutSessionId("cs_test_"), false);
  assert.equal(isStripeCheckoutSessionId("pi_test_a1b2C3"), false);
  assert.equal(isStripeCheckoutSessionId(null), false);
});

test("all non-mutating webhook acknowledgements require durable event classification", () => {
  const franchise = readFileSync("app/api/webhooks/stripe/route.ts", "utf8");
  const classes = readFileSync("app/api/webhooks/stripe/classes/route.ts", "utf8");
  const commerce = readFileSync("app/api/webhooks/stripe/products-services/route.ts", "utf8");
  const migration = readFileSync("supabase/migrations/2026-12-13-stripe-webhook-classification-ledger.sql", "utf8");
  const connectMigration = readFileSync("supabase/migrations/2026-12-13-stripe-webhook-connect-event-context.sql", "utf8");

  assert.match(franchise, /isExternallyManagedStripePayment/);
  assert.match(franchise, /club_record_stripe_webhook_classification/);
  assert.match(franchise, /if \(error\)\s*\{[\s\S]*return NextResponse\.json\([\s\S]*status: 500/);
  assert.match(classes, /club_record_stripe_webhook_classification/);
  assert.match(classes, /non_class_event/);
  assert.match(commerce, /error\.code === "42501" && kind === "checkout_expired"/);
  assert.match(commerce, /club_record_stripe_webhook_classification/);
  assert.match(migration, /provider_event_key text not null check/);
  assert.match(migration, /unique\(merchant_entity,processing_context,provider_event_key\)/);
  assert.match(migration, /p_processing_context text/);
  assert.match(migration, /p_object_id !~ '\^cs_\(test\|live\)_\[A-Za-z0-9\]\+\$'/);
  assert.match(classes, /p_processing_context: "classes"/);
  assert.match(commerce, /p_processing_context: "commerce"/);
  assert.match(franchise, /p_processing_context: "franchise_connect"/);
  assert.match(commerce, /shouldClassifyExternalCommercePayment\(event\)/);
  assert.ok(commerce.indexOf("if (shouldClassifyExternalCommercePayment(event))") < commerce.indexOf("let kind: string | undefined"),
    "external classification must be decided before ordinary event mapping");
  assert.match(commerce, /event\.type === "payment_intent\.payment_failed"\) \{\s*kind = "checkout_failed"/);
  assert.match(commerce, /if \(!attemptId\) return NextResponse\.json\(\{ error: "Stripe event is missing its payment-attempt reference" \}, \{ status: 400 \}\)/,
    "events with present but malformed R12 attempt metadata stay fail-closed");
  assert.match(commerce, /p_processing_context: "commerce"[\s\S]*p_classification: "external_connect_payment"/);
  assert.match(connectMigration, /merchant_entity='madhouse_products_services' and processing_context='commerce'/);
  assert.match(connectMigration, /p_application_fee_minor is null or p_application_fee_minor<=0/);
  assert.match(connectMigration, /p_event_type is null[\s\S]*?p_event_type not in/);
  assert.match(connectMigration, /p_connect_application_id is null[\s\S]*?p_connect_application_id !~ '\^ca_\[A-Za-z0-9\]\+\$'/);
  assert.match(connectMigration, /p_event_type not in \('payment_intent\.payment_failed','payment_intent\.succeeded','payment_intent\.processing'\)/);
  assert.doesNotMatch(connectMigration, /payment_intent\.payment_succeeded/);
  assert.doesNotMatch(connectMigration, /update public\.(club_payment_attempts|club_memberships|club_orders|club_payments)/i);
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
