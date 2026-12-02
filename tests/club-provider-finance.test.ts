import assert from "node:assert/strict";
import test from "node:test";
import { filterProviderFinanceTransactions, providerFinancePage } from "../lib/club-provider-finance";

const rows = Array.from({ length: 61 }, (_, index) => ({
  id: `row-${index}`, provider_account_key: index % 2 ? "carlton" : "rotherham",
  provider_transaction_reference: `PM-${index}`, provider_status: index % 3 ? "paid_out" : "failed",
  amount_minor: 1000, currency: "GBP", reconciliation_state: index % 4 ? "unmatched" : "matched",
  member_name: index === 4 ? "Abdul Haque" : null,
}));

test("provider finance filters can search the member/reference and scope status and account", () => {
  assert.equal(filterProviderFinanceTransactions(rows, " Abdul ", "", "").length, 1);
  assert.equal(filterProviderFinanceTransactions(rows, "PM-4", "paid_out", "rotherham").length, 4);
  assert.equal(filterProviderFinanceTransactions(rows, "", "failed", "carlton").length, 10);
});

test("provider finance history paginates without dropping transactions or allowing invalid page indexes", () => {
  const first = providerFinancePage(rows, 1);
  const third = providerFinancePage(rows, 3);
  const outOfRange = providerFinancePage(rows, 99);
  assert.equal(first.rows.length, 25);
  assert.equal(third.rows.length, 11);
  assert.equal(third.pageCount, 3);
  assert.equal(outOfRange.page, 3);
  assert.deepEqual([...first.rows, ...providerFinancePage(rows, 2).rows, ...third.rows].map(row => row.id), rows.map(row => row.id));
});
