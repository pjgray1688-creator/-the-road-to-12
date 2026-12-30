import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { buildExistingMemberSetupCheckoutBody, buildExistingMembershipObligationCheckoutBody, buildExistingMemberSubscriptionBody } from "../lib/stripe-join-provider";
import { existingMemberStripeEventPayload, existingMemberStripeSetupStatusEvent } from "../lib/stripe-existing-member-events";

test("existing-member payment-method setup is a setup-only off-session authorization with a verified customer", () => {
  const nextDueAt = "2026-12-20T00:00:00.000Z";
  const body = buildExistingMemberSetupCheckoutBody({ setupId: "setup-1", memberId: "member-1", membershipId: "membership-1", stripeCustomerId: "cus_12345", amountMinor: 3250, currency: "GBP", frequency: "monthly", nextDueAt, successUrl: "https://r12.test/success", cancelUrl: "https://r12.test/cancel" });
  assert.equal(body.get("mode"), "setup");
  const setupExpiry = Number(body.get("expires_at")) * 1000;
  assert.ok(setupExpiry > Date.now() + 11 * 60 * 60 * 1000 && setupExpiry <= Date.now() + 12 * 60 * 60 * 1000);
  assert.equal(body.get("customer"), "cus_12345");
  assert.equal(body.has("setup_intent_data[usage]"), false);
  assert.equal(body.get("consent_collection[payment_method_reuse_agreement][position]"), "auto");
  assert.match(body.get("custom_text[submit][message]") ?? "", /£32\.50 each month; first collection 20 Dec 2026/);
  assert.equal(body.get("setup_intent_data[metadata][amount_minor]"), "3250");
  assert.equal(body.get("setup_intent_data[metadata][currency]"), "GBP");
  assert.equal(body.get("setup_intent_data[metadata][frequency]"), "monthly");
  assert.equal(body.get("setup_intent_data[metadata][next_due_epoch]"), String(Date.parse(nextDueAt) / 1000));
  assert.equal(body.get("metadata[merchant_entity]"), "madhouse_franchise");
  assert.equal(body.has("line_items[0][price_data][unit_amount]"), false);
  assert.equal(body.has("payment_intent_data[metadata][membership_id]"), false);
});

test("existing membership obligation checkout uses only a trusted one-off amount and its exact obligation reference", () => {
  const body = buildExistingMembershipObligationCheckoutBody({ checkoutId: "checkout-1", memberId: "member-1", membershipId: "membership-1", obligationId: "obligation-1", stripeCustomerId: "cus_12345", amountMinor: 3200, currency: "GBP", description: "Madhouse membership payment", successUrl: "https://r12.test/success", cancelUrl: "https://r12.test/cancel" });
  assert.equal(body.get("mode"), "payment");
  assert.equal(body.get("line_items[0][price_data][unit_amount]"), "3200");
  assert.equal(body.get("metadata[obligation_id]"), "obligation-1");
  assert.equal(body.get("payment_intent_data[metadata][obligation_id]"), "obligation-1");
  assert.equal(body.has("line_items[0][price_data][recurring][interval]"), false);
  assert.equal(body.has("subscription_data[metadata][membership_id]"), false);
});

test("£27 membership recovery is a one-off Franchise-routed obligation payment", () => {
  const body = buildExistingMembershipObligationCheckoutBody({ checkoutId: "checkout-27", memberId: "member-1", membershipId: "membership-1", obligationId: "obligation-27", customerEmail: "acceptance@example.test", amountMinor: 2700, currency: "GBP", description: "Madhouse membership payment", successUrl: "https://r12.test/success", cancelUrl: "https://r12.test/cancel" });
  assert.equal(body.get("line_items[0][price_data][unit_amount]"), "2700");
  assert.equal(body.get("metadata[merchant_entity]"), "madhouse_franchise");
  assert.equal(body.get("metadata[obligation_id]"), "obligation-27");
  assert.equal(body.has("subscription_data[metadata][membership_id]"), false);
});

test("one-off checkout rejects missing amount, bad currency and invalid customer identifiers", () => {
  const base = { checkoutId: "checkout-1", memberId: "member-1", membershipId: "membership-1", obligationId: "obligation-1", amountMinor: 0, currency: "GBP", description: "Membership", successUrl: "https://r12.test/success", cancelUrl: "https://r12.test/cancel" };
  assert.throws(() => buildExistingMembershipObligationCheckoutBody(base), /obligation/);
  assert.throws(() => buildExistingMembershipObligationCheckoutBody({ ...base, amountMinor: 2000, currency: "gbp", customerEmail: "member@example.test" }), /obligation/);
  assert.throws(() => buildExistingMembershipObligationCheckoutBody({ ...base, amountMinor: 2000, stripeCustomerId: "tok_live_secret" }), /customer reference/);
});

test("member-authorised card setup remains separate from the gated recurring collection activation", () => {
  const actions = readFileSync("app/club/members/stripe-payments/actions.ts", "utf8");
  const provider = readFileSync("lib/stripe-join-provider.ts", "utf8");
  const setupAction = actions.slice(actions.indexOf("export async function createExistingMemberCardSetupAction"), actions.indexOf("export async function createExistingMemberObligationPaymentLinkAction"));
  const activationAction = actions.slice(actions.indexOf("export async function activateExistingMemberStripeRecurringAction"), actions.indexOf("export async function replaceExistingMemberStripePaymentMethodAction"));
  const setupProvider = provider.slice(provider.indexOf("export function createExistingMemberStripeSetupSession"), provider.indexOf("export function createExistingMemberStripeCustomer"));
  assert.doesNotMatch(setupAction, /if \(!enabled\(\)\)/);
  assert.doesNotMatch(setupProvider, /assertExistingMemberStripeActionEnabled/);
  assert.match(activationAction, /if \(!enabled\(\)\)/);
  assert.equal(buildExistingMemberSetupCheckoutBody({ setupId: "setup-1", memberId: "member-1", membershipId: "membership-1", stripeCustomerId: "cus_12345", amountMinor: 3250, currency: "GBP", frequency: "monthly", nextDueAt: new Date(Date.now() + 7 * 86400000).toISOString(), successUrl: "https://r12.test/success", cancelUrl: "https://r12.test/cancel" }).get("mode"), "setup");
});

test("recurring activation preserves the agreed amount, cadence and next due date without an immediate invoice", () => {
  const nextDueAt = new Date(Date.now() + 10 * 24 * 60 * 60 * 1000).toISOString();
  const body = buildExistingMemberSubscriptionBody({ setupId: "setup-2", memberId: "member-1", membershipId: "membership-1", stripeCustomerId: "cus_12345", paymentMethodId: "pm_12345", amountMinor: 3250, currency: "GBP", frequency: "quarterly", nextDueAt });
  assert.equal(body.get("items[0][price_data][unit_amount]"), "3250");
  assert.equal(body.get("items[0][price_data][recurring][interval]"), "month");
  assert.equal(body.get("items[0][price_data][recurring][interval_count]"), "3");
  assert.equal(Number(body.get("trial_end")), Math.floor(Date.parse(nextDueAt) / 1000));
  assert.equal(body.get("proration_behavior"), "none");
  assert.equal(body.has("add_invoice_items[0][price_data][unit_amount]"), false);
  assert.equal(body.has("items[0][price_data][recurring][usage_type]"), false);
});

test("signed setup-intent event mapping keeps setup authorization separate from subscription activation", () => {
  const payload = existingMemberStripeEventPayload({ id: "evt_123", type: "setup_intent.succeeded", created: 1_800_000_000, data: { object: { id: "seti_123", customer: "cus_123", payment_method: "pm_123", metadata: { existing_membership_setup_id: "11111111-1111-4111-8111-111111111111", amount_minor: "3250", currency: "GBP", frequency: "monthly", next_due_epoch: "1797724800" } } } }, "acct_123");
  assert.equal(payload?.ignore, false);
  if (payload && !payload.ignore) {
    assert.equal(payload.rpc.p_event_type, "setup_intent.succeeded");
    assert.equal(payload.rpc.p_payment_status, "succeeded");
    assert.equal(payload.rpc.p_payment_method_id, "pm_123");
    assert.equal(payload.rpc.p_subscription_id, null);
    assert.equal(payload.rpc.p_consent_amount_minor, 3250);
    assert.equal(payload.rpc.p_consent_currency, "GBP");
    assert.equal(payload.rpc.p_consent_frequency, "monthly");
    assert.equal(payload.rpc.p_consent_next_due_epoch, 1797724800);
  }
});

test("setup-intent event without a complete signed term consent record cannot authorize a card", () => {
  const payload = existingMemberStripeEventPayload({ id: "evt_129", type: "setup_intent.succeeded", created: 1_800_000_000, data: { object: { id: "seti_129", customer: "cus_123", payment_method: "pm_123", metadata: { existing_membership_setup_id: "11111111-1111-4111-8111-111111111111" } } } }, "acct_123");
  assert.equal(payload, null);
});

test("subscription cancellation events are account scoped and report the exact existing subscription", () => {
  const payload = existingMemberStripeEventPayload({ id: "evt_127", type: "customer.subscription.deleted", created: 1_800_000_002, data: { object: { id: "sub_123", customer: "cus_123", status: "canceled", metadata: { existing_membership_setup_id: "11111111-1111-4111-8111-111111111111" } } } }, "acct_123");
  assert.equal(payload?.ignore, false);
  if (payload && !payload.ignore) {
    assert.equal(payload.rpc.p_subscription_id, "sub_123");
    assert.equal(payload.rpc.p_payment_status, "canceled");
    assert.equal(payload.rpc.p_stripe_account_id, "acct_123");
  }
});

test("setup checkout return is not treated as payment confirmation and one-off webhook preserves exact obligation", () => {
  const flow = "22222222-2222-4222-8222-222222222222";
  const setupReturn = existingMemberStripeEventPayload({ id: "evt_124", type: "checkout.session.completed", created: 1_800_000_000, data: { object: { id: "cs_123", mode: "setup", metadata: { existing_membership_setup_id: flow } } } }, "acct_123");
  assert.deepEqual(setupReturn, { ignore: true });
  const unpaid = existingMemberStripeEventPayload({ id: "evt_126", type: "checkout.session.completed", created: 1_800_000_000, data: { object: { id: "cs_125", mode: "payment", payment_status: "unpaid", metadata: { existing_membership_checkout_id: flow } } } }, "acct_123");
  assert.deepEqual(unpaid, { ignore: true });
  const paid = existingMemberStripeEventPayload({ id: "evt_125", type: "checkout.session.completed", created: 1_800_000_001, data: { object: { id: "cs_124", mode: "payment", payment_status: "paid", amount_total: 3200, currency: "gbp", customer: "cus_123", payment_intent: "pi_123", metadata: { existing_membership_checkout_id: flow } } } }, "acct_123");
  assert.equal(paid?.ignore, false);
  if (paid && !paid.ignore) {
    assert.equal(paid.rpc.p_flow_id, flow);
    assert.equal(paid.rpc.p_amount_minor, 3200);
    assert.equal(paid.rpc.p_currency, "GBP");
    assert.equal(paid.rpc.p_payment_status, "paid");
  }
});

test("signed setup cancellation and expiry are flow-scoped and permit a fresh retry", () => {
  const flow = "22222222-2222-4222-8222-222222222222";
  assert.deepEqual(existingMemberStripeSetupStatusEvent({ id: "evt_128", type: "checkout.session.expired", created: 1_800_000_000, data: { object: { id: "cs_123", mode: "setup", metadata: { existing_membership_setup_id: flow } } } }, "acct_123"), {
    p_flow_id: flow, p_stripe_event_id: "evt_128", p_event_type: "checkout.session.expired", p_stripe_account_id: "acct_123", p_provider_object_id: "cs_123",
  });
  assert.deepEqual(existingMemberStripeSetupStatusEvent({ id: "evt_129", type: "setup_intent.canceled", created: 1_800_000_001, data: { object: { id: "seti_123", metadata: { existing_membership_setup_id: flow } } } }, "acct_123"), {
    p_flow_id: flow, p_stripe_event_id: "evt_129", p_event_type: "setup_intent.canceled", p_stripe_account_id: "acct_123", p_provider_object_id: "seti_123",
  });
  assert.equal(existingMemberStripeSetupStatusEvent({ id: "evt_130", type: "checkout.session.expired", created: 1_800_000_002, data: { object: { id: "cs_124", mode: "payment", metadata: { existing_membership_setup_id: flow } } } }, "acct_123"), null);
});
