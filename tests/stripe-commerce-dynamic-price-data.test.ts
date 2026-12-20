import assert from "node:assert/strict";
import test from "node:test";
import { createStripeCommerceCheckoutSession } from "../lib/stripe-commerce-provider";

test("dynamic Products & Services price_data covers unmapped catalogue and discounted total", async () => {
  const env = {
    NODE_ENV: "test",
    STRIPE_PRODUCTS_SERVICES_SECRET_KEY: "sk_test_productsonly",
    STRIPE_PRODUCTS_SERVICES_WEBHOOK_SECRET: "whsec_products_only",
    STRIPE_PRODUCTS_SERVICES_ACCOUNT_ID: "acct_products",
    STRIPE_PRODUCTS_SERVICES_MODE: "test",
  } as NodeJS.ProcessEnv;
  const names = Object.keys(env);
  const prior = Object.fromEntries(names.map(name => [name, process.env[name]]));
  Object.assign(process.env, env);
  const calls: string[] = [];
  const fetcher = (async (url: string | URL | Request, init?: RequestInit) => {
    const path = String(url).replace("https://api.stripe.com/v1", "");
    calls.push(path);
    if (path === "/account") return Response.json({ id: "acct_products", company: { name: "Madhouse Products & Services Limited" } });
    if (path === "/checkout/sessions") {
      const body = new URLSearchParams(String(init?.body));
      assert.equal(body.get("mode"), "payment");
      assert.equal(body.get("metadata[merchant_entity]"), "madhouse_products_services");
      assert.equal(body.get("payment_intent_data[metadata][merchant_entity]"), "madhouse_products_services");
      assert.equal(body.get("line_items[0][price]"), null);
      assert.equal(body.get("line_items[0][price_data][unit_amount]"), "1250");
      assert.equal(body.get("line_items[0][price_data][product_data][name]"), "Protein powder");
      assert.equal(body.get("line_items[0][quantity]"), "2");
      assert.equal(body.get("line_items[1][price]"), null);
      assert.equal(body.get("line_items[1][price_data][unit_amount]"), "1300");
      assert.equal(body.get("line_items[1][price_data][product_data][name]"), "Training belt");
      assert.equal(body.get("line_items[1][quantity]"), "1");
      return Response.json({ id: "cs_test_dynamic", url: "https://checkout.stripe.test/cs_test_dynamic", mode: "payment", status: "open", payment_status: "unpaid", amount_total: 3800, payment_intent: null, customer: "cus_products" });
    }
    return new Response("{}", { status: 404 });
  }) as typeof fetch;
  try {
    const session = await createStripeCommerceCheckoutSession({
      attemptId: "attempt-dynamic",
      orderId: "order-dynamic",
      userId: "user-dynamic",
      customerEmail: "member@example.test",
      totalMinor: 3800,
      currency: "GBP",
      successUrl: "https://app.test/member-hub/shop?payment=processing",
      cancelUrl: "https://app.test/member-hub/shop?payment=cancelled",
      lines: [
        { productId: "local-product-1", productName: "Protein powder", quantity: 2, unitPriceMinor: 1250, currency: "GBP" },
        { productId: "local-product-2", productName: "Training belt", quantity: 1, unitPriceMinor: 2000, currency: "GBP" },
      ],
    }, fetcher);
    assert.equal(session.id, "cs_test_dynamic");
    assert.deepEqual(calls, ["/account", "/checkout/sessions"]);
  } finally {
    for (const [name, value] of Object.entries(prior)) if (value === undefined) delete process.env[name]; else process.env[name] = value;
  }
});
