import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { categoryNetSales, financeTransactionsCsv, moneyMinor, providerStatusTotal, summarizeCommercePayments, sumGbpRefunds } from "../lib/club-finance-dashboard";

test("category totals keep unclassified ordinary shop income and exclude only explicit categories", () => {
  const rows = [
    { category: "classes", sales_minor: 10_000, refund_minor: 1_250, net_minor: 8_750 },
    { category: "uncategorized", sales_minor: 2_000, refund_minor: 0, net_minor: 2_000 },
  ];
  assert.equal(categoryNetSales(rows), 10_750);
  assert.equal(categoryNetSales(rows, ["uncategorized"]), 8_750);
  assert.equal(categoryNetSales(rows, ["membership"]), 10_750);
  assert.equal(categoryNetSales([{ ...rows[0], net_minor: 8_749 }]), undefined);
  assert.equal(categoryNetSales(undefined), undefined);
});

test("provider received values include only provider-paid-out GBP records", () => {
  const rows = [
    { status: "paid_out", count: 1476, amount_minor: 3_948_644, currency: "GBP" },
    { status: "confirmed", count: 8, amount_minor: 24_700, currency: "GBP" },
    { status: "paid_out", count: 2, amount_minor: 9_999, currency: "USD" },
    { status: "paid_out", count: 3, amount_minor: 50_000, currency: "GBP", r12_duplicate: true },
  ];
  assert.equal(providerStatusTotal(rows, "paid_out"), 3_948_644);
  assert.equal(providerStatusTotal(rows, "confirmed"), 24_700);
  assert.equal(providerStatusTotal(rows, "pending_submission"), 0);
  assert.equal(providerStatusTotal(undefined, "paid_out"), undefined);
});

test("money formatting does not turn missing data into zero", () => {
  assert.equal(moneyMinor(0), "£0.00");
  assert.equal(moneyMinor(undefined), "Incomplete");
});

test("Finance export escapes values and keeps provider rows separate from category totals", () => {
  const csv = financeTransactionsCsv([
    { date:"2026-12-01T10:00:00Z",source:"R12 commerce order",reference:"order,1",venue:"Carlton",category:"classes",receivingAccount:"madhouse_products_services",grossMinor:5000,currency:"GBP",status:"paid",providerStatus:"paid",reconciliation:"R12 order" },
    { date:"2026-12-02T10:00:00Z",source:"GoCardless provider transaction",reference:"GC-1",venue:"carlton",category:"Unclassified provider payment",grossMinor:7500,currency:"GBP",status:"paid_out",providerStatus:"paid_out",reconciliation:"unmatched" },
    { date:"2026-12-03T10:00:00Z",source:"R12 refund",reference:"order,1",venue:"Carlton",category:"Refund",grossMinor:0,refundMinor:500,currency:"GBP",status:"refunded" },
  ]);
  assert.match(csv, /customer,source,reference,venue,revenue_category,provider_or_account,gross_minor,fees_minor,refund_minor,net_minor/);
  assert.match(csv, /"order,1"/);
  assert.match(csv, /Unclassified provider payment/);
  assert.match(csv, /"0","","500","-500"/);
});

test("R12 receipts exclude wallet redemptions and non-GBP events from fresh cash", () => {
  const result=summarizeCommercePayments([
    {amount_minor:5000,currency:"GBP",method:"card",status:"paid"},
    {amount_minor:2500,currency:"GBP",method:"balance",status:"paid"},
    {amount_minor:1000,currency:"GBP",method:"card",status:"pending"},
    {amount_minor:700,currency:"GBP",method:"card",status:"failed"},
    {amount_minor:300,currency:"GBP",method:"card",status:"cancelled"},
    {amount_minor:800,currency:"USD",method:"card",status:"paid"},
  ]);
  assert.deepEqual(result,{receivedMinor:5000,paidCashMinor:0,paidStripeMinor:5000,paidOtherMinor:0,balanceRedemptionsMinor:2500,processingMinor:1000,failedMinor:700,cancelledMinor:300,otherCurrencyCount:1});
  assert.equal(summarizeCommercePayments(undefined),undefined);
  assert.equal(sumGbpRefunds([{amount_minor:300,currency:"GBP"},{amount_minor:100,currency:"USD"}])?.amountMinor,300);
  assert.equal(sumGbpRefunds([{amount_minor:300}]),undefined);
});

test("Finance reads the imported Stripe provider ledger through a finance-gated RPC", () => {
  const page=readFileSync("app/club/payments/page.tsx","utf8");
  assert.match(page,/rpc\("club_list_stripe_finance_transactions"/);
  assert.match(page,/Imported Stripe activity/);
  assert.match(page,/Total received income/);
  assert.match(page,/Unlinked Stripe payments remain provisional historical membership classification/);
  const correction=readFileSync("supabase/migrations/2026-12-14-madhouse-finance-classification-acceptance.sql","utf8");
  assert.match(correction,/club_capability_allowed\(p_organisation_id,auth\.uid\(\),'finance\.view'\)/);
  assert.match(correction,/t\.provider_type='stripe'/);
  assert.match(correction,/source_duplicate/);
  assert.match(correction,/revoke all on function public\.club_list_stripe_finance_transactions[^;]+ from public,anon,authenticated/);
});

test("Finance keeps headline evidence compact and exposes reconciliation before transaction histories", () => {
  const page = readFileSync("app/club/payments/page.tsx", "utf8");
  assert.match(page, /club-finance-metric-detail/);
  assert.match(page, /club-finance-breakdowns/);
  assert.match(page, /GoCardless reconciliation/);
  assert.match(page, /Stripe reconciliation/);
  assert.match(page, /Pending payments/);
  assert.match(page, /Failed payment attempts/);
  assert.match(page, /Recorded refunds/);
  assert.match(page, /club-provider-history/);
  assert.match(page, /Transaction history/);
});
