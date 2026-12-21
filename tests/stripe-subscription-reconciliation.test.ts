import assert from "node:assert/strict";
import test from "node:test";
import { prepareStripeFinancialImport, retrieveStripeCustomerDirectory, retrieveStripeDisputeFinancialSnapshot, retrieveStripeFinancialSnapshot, retrieveStripeSubscriptionSnapshot, stripeSubscriptionCoveragePeriod, type StripeFinancialSnapshot } from "../lib/stripe-subscription-reconciliation";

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
    if (url.pathname === "/v1/invoices") return new Response(JSON.stringify({ error: { type: "invalid_request_error", code: "permission_denied", permission: "invoices_read" } }), { status: 403 });
    return Response.json({ data: [], has_more: false });
  };
  try {
    const result = await retrieveStripeSubscriptionSnapshot("madhouse_franchise", fetcher);
    assert.deepEqual(result.error, { resource: "invoices", status: 403, code: "permission_denied", missingPermission: "invoices_read", reason: "http" });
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

test("targeted dispute recovery retrieves both dp_ and du_ Stripe dispute IDs without a full history scan", async () => {
  const saved = saveEnvironment();
  configureTestFranchise();
  const requests: string[] = [];
  const fetcher: typeof fetch = async input => {
    const url = new URL(String(input));
    requests.push(url.pathname);
    if (url.pathname === "/v1/account") return Response.json({ id: "acct_franchise", company: { name: "Madhouse Franchise Limited" } });
    if (url.pathname.startsWith("/v1/disputes/")) return Response.json({ id: url.pathname.split("/").at(-1), charge: "ch_1", amount: 2500, currency: "gbp", status: "lost" });
    if (url.pathname === "/v1/charges/ch_1") return Response.json({ id: "ch_1", customer: "cus_1", payment_intent: "pi_1", amount: 2500, currency: "gbp", paid: true, captured: true });
    throw new Error(`Unexpected full-history request: ${url.pathname}`);
  };
  try {
    for (const disputeId of ["dp_1", "du_1"]) {
      const snapshot = await retrieveStripeDisputeFinancialSnapshot("madhouse_franchise", disputeId, fetcher);
      const row = prepareStripeFinancialImport(snapshot).find(event => event.event_kind === "dispute");
      assert.ok(row);
      assert.equal(row.provider_transaction_reference, disputeId);
      assert.equal(row.provider_customer_reference, "cus_1");
      assert.equal(row.event_kind, "dispute");
    }
    assert.equal(requests.filter(path => path.startsWith("/v1/disputes/")).length, 2);
    assert.equal(requests.filter(path => path === "/v1/charges/ch_1").length, 2);
    assert.ok(!requests.some(path => path === "/v1/charges" || path === "/v1/payment_intents" || path === "/v1/disputes"));
  } finally { restoreEnvironment(saved); }
});

test("financial history retrieval paginates every required Stripe resource without requesting write methods", async () => {
  const saved = saveEnvironment();
  configureTestFranchise();
  process.env.STRIPE_PRODUCTS_SERVICES_SECRET_KEY = "sk_test_products123";
  process.env.STRIPE_PRODUCTS_SERVICES_WEBHOOK_SECRET = "whsec_products";
  process.env.STRIPE_PRODUCTS_SERVICES_ACCOUNT_ID = "acct_products";
  process.env.STRIPE_PRODUCTS_SERVICES_MODE = "test";
  const requests: URL[] = [];
  const fetcher: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    assert.equal(init?.method ?? "GET", "GET");
    requests.push(url);
    if (url.pathname === "/v1/account") return Response.json({ id: "acct_franchise", company: { name: "Madhouse Franchise Limited" } });
    const cursor = url.searchParams.get("starting_after");
    const id = cursor ? `obj_${Number(cursor.slice(4)) + 1}` : "obj_1";
    return Response.json({ data: [{ id }], has_more: url.pathname === "/v1/charges" && Number(id.slice(4)) < 21 });
  };
  try {
    // Test both configured account routes; one resource deliberately exceeds
    // the former 20-page ceiling to prove pagination does not report partial as complete.
    const result = await retrieveStripeFinancialSnapshot("madhouse_franchise", fetcher);
    assert.equal(result.charges.pages, 21);
    assert.equal(result.charges.complete, true);
    assert.equal(result.customers.complete, true);
    assert.ok(requests.some(url => url.pathname === "/v1/payment_intents"));
    assert.ok(requests.some(url => url.pathname === "/v1/balance_transactions"));
    assert.ok(!requests.some(url => url.pathname === "/v1/subscriptions"));
    assert.ok(requests.some(url => url.pathname === "/v1/invoices"), "invoice history is read for recurring membership period evidence");
  } finally { restoreEnvironment(saved); }
});

test("Stripe financial normalization treats Charges as canonical and retains refunds, disputes and settlement evidence", () => {
  const empty = { data: [], pages: 0, complete: true };
  const snapshot: StripeFinancialSnapshot = {
    account: "madhouse_products_services", customers: empty,
    paymentIntents: { ...empty, data: [
      { id: "pi_paid", customer: "cus_a", invoice: "in_a", status: "succeeded", amount: 4500, amount_received: 4500, currency: "gbp", created: 100,
        description: "ClubManager monthly membership CM-123", metadata: { legacy_membership_reference: "CM-123" } },
      { id: "pi_failed", customer: "cus_b", status: "requires_payment_method", amount: 4500, currency: "gbp", created: 200 },
    ] },
    charges: { ...empty, data: [
      { id: "ch_paid", customer: "cus_a", payment_intent: "pi_paid", amount: 4500, amount_refunded: 1000, currency: "gbp", paid: true, captured: true, created: 100,
        balance_transaction: "txn_paid", description: "Monthly membership CM-123", metadata: { member_id: "CM-123" } },
      { id: "ch_failed", customer: "cus_b", payment_intent: "pi_failed", amount: 4500, currency: "gbp", paid: false, failure_code: "card_declined", created: 200 },
    ] },
    refunds: { ...empty, data: [{ id: "re_a", charge: "ch_paid", payment_intent: "pi_paid", amount: 1000, currency: "gbp", status: "succeeded", created: 300, balance_transaction: "txn_refund" }] },
    disputes: { ...empty, data: [{ id: "dp_a", charge: "ch_paid", payment_intent: "pi_paid", amount: 4500, currency: "gbp", status: "lost", created: 400 }] },
    balanceTransactions: { ...empty, data: [
      { id: "txn_paid", source: "ch_paid", amount: 4500, fee: 110, net: 4390, currency: "gbp", status: "available", type: "charge", created: 101, payout: "po_a" },
      { id: "txn_refund", source: "re_a", amount: -1000, fee: 0, net: -1000, currency: "gbp", status: "available", type: "refund", created: 301, payout: "po_a" },
    ] },
    payouts: empty, error: null,
  };
  const rows = prepareStripeFinancialImport(snapshot);
  assert.deepEqual(rows.map(row => row.provider_transaction_reference), ["ch_paid", "ch_failed", "re_a", "dp_a"]);
  assert.equal(rows[0].gross_minor, 4500);
  assert.equal(rows[0].fee_minor, 110);
  assert.equal(rows[0].net_minor, 4390);
  assert.equal(rows[0].invoice_reference, "in_a");
  assert.equal(rows[0].payout_reference, "po_a");
  assert.equal(rows[0].metadata.stripe_description, "Monthly membership CM-123");
  assert.equal(rows[0].metadata.payment_intent_description, "ClubManager monthly membership CM-123");
  assert.deepEqual(rows[0].metadata.stripe_metadata, { charge: { member_id: "CM-123" }, payment_intent: { legacy_membership_reference: "CM-123" } });
  assert.equal(rows[1].gross_minor, 0);
  assert.equal(rows[2].gross_minor, -1000);
  assert.equal(rows[2].provider_customer_reference, "cus_a");
  assert.equal(rows[3].event_kind, "dispute");
  assert.ok(!rows.some(row => row.provider_transaction_reference === "pi_paid" || row.provider_transaction_reference === "pi_failed"));
});

test("Stripe financial import retains bounded description and metadata evidence for membership-purpose review", () => {
  const empty = { data: [], pages: 0, complete: true };
  const snapshot: StripeFinancialSnapshot = {
    account: "madhouse_products_services", customers: empty,
    paymentIntents: { ...empty, data: [{ id: "pi_legacy", customer: "cus_legacy", status: "succeeded", amount: 2700,
      amount_received: 2700, currency: "gbp", description: "ClubManager monthly membership CM-778",
      metadata: { legacy_membership_reference: "CM-778" } }] },
    charges: { ...empty, data: [{ id: "ch_legacy", customer: "cus_legacy", payment_intent: "pi_legacy", amount: 2700,
      currency: "gbp", paid: true, captured: true, description: "Monthly membership CM-778", metadata: { member_id: "CM-778" } }] },
    refunds: empty, disputes: empty, balanceTransactions: empty, payouts: empty, error: null,
  };
  const [row] = prepareStripeFinancialImport(snapshot);
  assert.equal(row.provider_transaction_reference, "ch_legacy");
  assert.equal(row.invoice_reference, null, "standalone PaymentIntents remain representable without an invoice");
  assert.equal(row.metadata.stripe_description, "Monthly membership CM-778");
  assert.equal(row.metadata.payment_intent_description, "ClubManager monthly membership CM-778");
  assert.deepEqual(row.metadata.stripe_metadata, { charge: { member_id: "CM-778" }, payment_intent: { legacy_membership_reference: "CM-778" } });
});

test("only an exact paid subscription-cycle invoice yields automatic membership coverage evidence", () => {
  const empty = { data: [], pages: 0, complete: true };
  const start = 1_735_689_600;
  const end = 1_738_368_000;
  const snapshot: StripeFinancialSnapshot = {
    account: "madhouse_products_services", customers: empty,
    paymentIntents: { ...empty, data: [{ id: "pi_cycle", customer: "cus_cycle", invoice: "in_cycle", status: "succeeded", amount: 2700, amount_received: 2700, currency: "gbp" }] },
    charges: { ...empty, data: [{ id: "ch_cycle", customer: "cus_cycle", payment_intent: "pi_cycle", invoice: "in_cycle", amount: 2700,
      currency: "gbp", paid: true, captured: true, amount_refunded: 0, disputed: false }] },
    invoices: { ...empty, data: [{ id: "in_cycle", customer: "cus_cycle", subscription: "sub_cycle", status: "paid", paid: true,
      amount_paid: 2700, amount_due: 2700, amount_remaining: 0, currency: "gbp", billing_reason: "subscription_cycle",
      period_start: start, period_end: end }] },
    refunds: empty, disputes: empty, balanceTransactions: empty, payouts: empty, error: null,
  };
  const [row] = prepareStripeFinancialImport(snapshot);
  assert.equal(row.membership_coverage_evidence?.invoice_reference, "in_cycle");
  assert.equal(row.membership_coverage_evidence?.subscription_reference, "sub_cycle");
  assert.equal(row.membership_coverage_evidence?.amount_minor, 2700);
  const refunded = prepareStripeFinancialImport({ ...snapshot,
    charges: { ...snapshot.charges, data: [{ ...snapshot.charges.data[0], amount_refunded: 1 }] } })[0];
  assert.equal(refunded.membership_coverage_evidence, undefined);
});

test("paid automatic payout settlement reads attach payout evidence to the matching balance transaction", async () => {
  const saved = saveEnvironment();
  configureTestFranchise();
  const requestedPayoutBalance = [] as string[];
  const fetcher: typeof fetch = async (input, init) => {
    assert.equal(init?.method ?? "GET", "GET");
    const url = new URL(String(input));
    if (url.pathname === "/v1/account") return Response.json({ id: "acct_franchise", company: { name: "Madhouse Franchise Limited" } });
    if (url.pathname === "/v1/payouts") return Response.json({ data: [{ id: "po_paid", amount: 4390, currency: "gbp", status: "paid", automatic: true, arrival_date: 1700001000 }], has_more: false });
    if (url.pathname === "/v1/balance_transactions" && url.searchParams.has("payout")) {
      requestedPayoutBalance.push(url.searchParams.get("payout")!);
      return Response.json({ data: [{ id: "txn_charge", source: "ch_paid", amount: 4500, fee: 110, net: 4390, currency: "gbp", status: "available", type: "charge", created: 1700000000 }], has_more: false });
    }
    if (url.pathname === "/v1/balance_transactions") return Response.json({ data: [{ id: "txn_charge", source: "ch_paid", amount: 4500, fee: 110, net: 4390, currency: "gbp", status: "available", type: "charge", created: 1700000000 }], has_more: false });
    if (url.pathname === "/v1/charges") return Response.json({ data: [{ id: "ch_paid", customer: "cus_1", payment_intent: "pi_1", amount: 4500, currency: "gbp", paid: true, captured: true, balance_transaction: "txn_charge" }], has_more: false });
    return Response.json({ data: [], has_more: false });
  };
  try {
    const snapshot = await retrieveStripeFinancialSnapshot("madhouse_franchise", fetcher);
    assert.equal(snapshot.error, null);
    assert.deepEqual(requestedPayoutBalance, ["po_paid"]);
    const charge = prepareStripeFinancialImport(snapshot).find(row => row.provider_transaction_reference === "ch_paid");
    assert.equal(charge?.payout_reference, "po_paid");
    assert.equal(charge?.fee_minor, 110);
    assert.equal(charge?.net_minor, 4390);
  } finally { restoreEnvironment(saved); }
});
