import assert from "node:assert/strict";
import test from "node:test";
import { retrieveStripeSubscriptionSnapshot, stripeSubscriptionCoveragePeriod } from "../lib/stripe-subscription-reconciliation";

const variableNames = [
  "STRIPE_FRANCHISE_SECRET_KEY", "STRIPE_FRANCHISE_WEBHOOK_SECRET",
  "STRIPE_FRANCHISE_ACCOUNT_ID", "STRIPE_FRANCHISE_MODE",
] as const;

function configureTestFranchise() {
  process.env.STRIPE_FRANCHISE_SECRET_KEY = "sk_test_1234567890";
  process.env.STRIPE_FRANCHISE_WEBHOOK_SECRET = "whsec_test";
  process.env.STRIPE_FRANCHISE_ACCOUNT_ID = "acct_franchise";
  process.env.STRIPE_FRANCHISE_MODE = "test";
}

function saveEnvironment(): Record<(typeof variableNames)[number], string | undefined> {
  return Object.fromEntries(variableNames.map(name => [name, process.env[name]])) as Record<(typeof variableNames)[number], string | undefined>;
}

function restoreEnvironment(saved: Record<(typeof variableNames)[number], string | undefined>) {
  for (const name of variableNames) {
    if (saved[name] === undefined) delete process.env[name];
    else process.env[name] = saved[name];
  }
}

test("Franchise reconciliation reads paginated provider records without mutating them", async () => {
  const saved = saveEnvironment();
  configureTestFranchise();
  const requests: Array<{ url: URL; method: string }> = [];
  const fetcher: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    requests.push({ url, method });
    if (url.pathname === "/v1/account") return Response.json({ id: "acct_franchise", company: { name: "Madhouse Franchise Limited" } });
    const resource = url.pathname.split("/").at(-1)!;
    const cursor = url.searchParams.get("starting_after");
    if (resource === "subscriptions") {
      const row = cursor ? { id: "sub_2", customer: "cus_1", status: "active" } : { id: "sub_1", customer: "cus_1", status: "past_due" };
      return Response.json({ data: [row], has_more: !cursor });
    }
    return Response.json({ data: [], has_more: false });
  };

  try {
    const result = await retrieveStripeSubscriptionSnapshot("madhouse_franchise", fetcher);
    assert.equal(result.error, null);
    assert.equal(result.subscriptions.complete, true);
    assert.deepEqual(result.subscriptions.data.map(row => row.id), ["sub_1", "sub_2"]);
    assert.equal(result.subscriptions.pages, 2);
    assert.ok(requests.every(row => row.method === "GET"));
    assert.ok(requests.some(row => row.url.pathname === "/v1/subscriptions" && row.url.searchParams.get("status") === "all"));
    assert.ok(requests.some(row => row.url.searchParams.get("starting_after") === "sub_1"));
  } finally {
    restoreEnvironment(saved);
  }
});

test("a failed or truncated provider read is never presented as a complete empty account", async () => {
  const saved = saveEnvironment();
  configureTestFranchise();
  const fetcher: typeof fetch = async (input) => {
    const url = new URL(String(input));
    if (url.pathname === "/v1/account") return Response.json({ id: "acct_franchise", company: { name: "Madhouse Franchise Limited" } });
    if (url.pathname === "/v1/invoices") return new Response(JSON.stringify({ error: { type: "invalid_request_error", code: "permission_denied" } }), { status: 403 });
    return Response.json({ data: [], has_more: false });
  };
  try {
    const result = await retrieveStripeSubscriptionSnapshot("madhouse_franchise", fetcher);
    assert.deepEqual(result.error, { resource: "invoices", status: 403, code: "permission_denied", reason: "http" });
    assert.equal(result.invoices.complete, false);
    assert.equal(result.invoices.pages, 0);
    assert.equal(result.customers.complete, true);
  } finally {
    restoreEnvironment(saved);
  }
});

test("coverage dates use provider subscription periods in UTC", () => {
  const period = stripeSubscriptionCoveragePeriod({ id: "sub_1", customer: "cus_1", status: "active", current_period_start: 1_764_000_000, current_period_end: 1_766_678_400 });
  assert.equal(period.start, new Date(1_764_000_000 * 1000).toISOString());
  assert.equal(period.end, new Date(1_766_678_400 * 1000).toISOString());
});
