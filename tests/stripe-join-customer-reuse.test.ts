import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createStripeCheckoutSession } from "../lib/stripe-join-provider";

const envNames = ["STRIPE_FRANCHISE_SECRET_KEY", "STRIPE_FRANCHISE_WEBHOOK_SECRET", "STRIPE_FRANCHISE_ACCOUNT_ID", "STRIPE_FRANCHISE_MODE", "STRIPE_FRANCHISE_LIVE_ENABLED"] as const;
const save = () => Object.fromEntries(envNames.map(name => [name, process.env[name]])) as Record<(typeof envNames)[number], string | undefined>;
const restore = (values: Record<(typeof envNames)[number], string | undefined>) => {
  for (const name of envNames) if (values[name] === undefined) delete process.env[name]; else process.env[name] = values[name];
};
const configure = () => Object.assign(process.env, {
  NODE_ENV: "test", STRIPE_FRANCHISE_SECRET_KEY: "sk_test_franchisefixture",
  STRIPE_FRANCHISE_WEBHOOK_SECRET: "whsec_franchisefixture", STRIPE_FRANCHISE_ACCOUNT_ID: "acct_franchisefixture",
  STRIPE_FRANCHISE_MODE: "test", STRIPE_FRANCHISE_LIVE_ENABLED: "false",
});

test("restarted Checkout reuses its exact Stripe customer and does not ask Stripe to create another", async () => {
  const original = save(); configure();
  try {
    const requests: Request[] = [];
    await createStripeCheckoutSession({
      requestId: "join_123", generation: 2, membershipProductId: "prod_r12", email: "verified@example.test",
      productName: "Standard Monthly", checkoutKind: "monthly_recurring", joiningFeeMinor: 2200,
      recurringAmountMinor: 2700, upfrontAmountMinor: 4900, currency: "GBP", stripeCustomerId: "cus_existing123",
      successUrl: "https://preview.r12.test/join/success", cancelUrl: "https://preview.r12.test/join/cancel",
    }, async (input, init) => {
      const request = new Request(String(input), init); requests.push(request);
      if (request.url.endsWith("/account")) return Response.json({ id: "acct_franchisefixture", company: { name: "Madhouse Franchise Limited" } });
      return Response.json({ id: "cs_test_r12", url: "https://checkout.stripe.test/session", mode: "subscription", status: "open", payment_status: "unpaid", amount_total: 4900, payment_intent: null, customer: "cus_existing123", subscription: null });
    });
    const body = new URLSearchParams(await requests[1].text());
    assert.equal(body.get("customer"), "cus_existing123");
    assert.equal(body.get("customer_email"), null);
    assert.equal(body.get("customer_creation"), null);
    assert.equal(body.get("line_items[0][price_data][recurring][interval]"), "month");
    assert.equal(body.get("line_items[1][price_data][unit_amount]"), "2200");
    assert.equal(new Headers(requests[1].headers).get("idempotency-key"), "r12-join-join_123-stripe-2");
  } finally { restore(original); }
});

test("new customers remain created by the existing Checkout flow and live Franchise checkout stays gated", async () => {
  const original = save(); configure();
  try {
    const requests: Request[] = [];
    await createStripeCheckoutSession({
      requestId: "join_new", generation: 1, membershipProductId: "prod_r12", email: "verified@example.test",
      productName: "Day Pass", checkoutKind: "one_off", joiningFeeMinor: 0, recurringAmountMinor: 500,
      upfrontAmountMinor: 500, currency: "GBP", successUrl: "https://preview.r12.test/ok", cancelUrl: "https://preview.r12.test/no",
    }, async (input, init) => { const request = new Request(String(input), init); requests.push(request); return request.url.endsWith("/account")
      ? Response.json({ id: "acct_franchisefixture", company: { name: "Madhouse Franchise Limited" } })
      : Response.json({ id: "cs_test_new", url: "https://checkout.stripe.test/session", mode: "payment", status: "open", payment_status: "unpaid", amount_total: 500, payment_intent: "pi_test_new", customer: "cus_new", subscription: null }); });
    const body = new URLSearchParams(await requests[1].text());
    assert.equal(body.get("customer_email"), "verified@example.test");
    assert.equal(body.get("customer_creation"), "always");
    assert.equal(body.get("mode"), "payment");
    assert.equal(body.get("line_items[0][price_data][recurring][interval]"), null);
    process.env.STRIPE_FRANCHISE_SECRET_KEY = "sk_live_franchisefixture";
    process.env.STRIPE_FRANCHISE_MODE = "live";
    await assert.rejects(() => createStripeCheckoutSession({
      requestId: "join_live", generation: 1, membershipProductId: "prod_r12", email: "verified@example.test", productName: "Standard Monthly",
      checkoutKind: "monthly_recurring", joiningFeeMinor: 2200, recurringAmountMinor: 2700, upfrontAmountMinor: 4900, currency: "GBP",
      successUrl: "https://app.r12.live/ok", cancelUrl: "https://app.r12.live/no",
    }, fetch), /live Stripe Checkout is not enabled/);
  } finally { restore(original); }
});

test("forward migration retains the authenticated membership-preparation boundary and stored customer on retry", () => {
  const migration = readFileSync("supabase/migrations/2027-02-25-stripe-join-customer-reuse.sql", "utf8");
  const action = readFileSync("app/club/join/actions.ts", "utf8");
  assert.match(migration, /security definer set search_path=pg_catalog,public/);
  assert.match(migration, /where id=p_request_id and user_id=auth\.uid\(\)/);
  assert.match(migration, /prior\.customer_id=r\.customer_id/);
  assert.match(migration, /Several Franchise Stripe customers are mapped to this R12 customer/);
  const retryBlock = migration.match(/if p_replace_reference is not null then[\s\S]*?elsif r\.stripe_checkout_generation=0/)?.[0] ?? "";
  assert.ok(retryBlock);
  assert.doesNotMatch(retryBlock, /stripe_customer_id=null/);
  assert.match(migration, /'stripe_customer_id',r\.stripe_customer_id/);
  assert.match(migration, /has_function_privilege\('authenticated',[\s\S]*'EXECUTE'\)/);
  assert.match(migration, /has_function_privilege\('anon',[\s\S]*'EXECUTE'\)/);
  assert.match(action, /stripeCustomerId: context\.stripe_customer_id/);
  assert.match(action, /club_bind_stripe_join_account/);
});
