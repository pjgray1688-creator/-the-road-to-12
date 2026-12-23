import assert from "node:assert/strict";
import test from "node:test";
import { retrieveGoCardlessPaymentPage } from "../lib/gocardless-account-reconciliation";

test("GoCardless recovery reads one bounded payment page and preserves account cursor", async () => {
  const env = process.env;
  const keys = ["GOCARDLESS_ROTHERHAM_ACCESS_TOKEN", "GOCARDLESS_ROTHERHAM_WEBHOOK_SECRET", "GOCARDLESS_ROTHERHAM_ENVIRONMENT"];
  const original = keys.map(key => env[key]);
  process.env.GOCARDLESS_ROTHERHAM_ACCESS_TOKEN = "test-token";
  process.env.GOCARDLESS_ROTHERHAM_WEBHOOK_SECRET = "test-secret";
  process.env.GOCARDLESS_ROTHERHAM_ENVIRONMENT = "live";
  let requested = "";
  const fetcher = (async (input: RequestInfo | URL) => {
    requested = String(input);
    return Response.json({ payments: [{ id: "PM123", status: "paid_out", amount: "2700", currency: "GBP", charge_date: "2026-12-22", links: { customer: "CU123", mandate: "MD123" } }], meta: { cursors: { after: "opaque-next-page" } } });
  }) as typeof fetch;
  try {
    const page = await retrieveGoCardlessPaymentPage("rotherham", { createdAfter: "2026-12-01T00:00:00Z", limit: 20 }, fetcher);
    const url = new URL(requested);
    assert.equal(url.pathname, "/payments");
    assert.equal(url.searchParams.get("limit"), "20");
    assert.equal(page.records[0]?.amountMinor, 2700);
    assert.equal(page.records[0]?.customerId, "CU123");
    assert.equal(page.records[0]?.mandateId, "MD123");
    assert.equal(page.next, "opaque-next-page");
    assert.equal(page.hasMore, true);
  } finally {
    keys.forEach((key, index) => { if (original[index] === undefined) delete env[key]; else env[key] = original[index]; });
  }
});
