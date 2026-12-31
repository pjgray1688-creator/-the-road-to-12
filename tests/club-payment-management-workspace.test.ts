import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { filterPaymentAttentionRows, summarizePaymentAttention, type ClubPaymentAttentionRow } from "../lib/club-payment-management";

const row = (state: string, options: Partial<ClubPaymentAttentionRow> = {}): ClubPaymentAttentionRow => ({
  membership_id: `membership-${state}`,
  customer_id: "member-1",
  amount_minor: 2700,
  currency: "GBP",
  next_due_at: "2026-12-29T00:00:00Z",
  state,
  access_suspended: false,
  ...options,
});

test("payment workspace keeps processing, retries, grace and overdue debts distinct", () => {
  const summary = summarizePaymentAttention([
    row("payment_pending"), row("retry_scheduled"), row("grace"), row("overdue", { access_suspended: true }), row("failed"),
  ]);
  assert.deepEqual(summary, { total: 5, failed: 1, retrying: 1, processing: 1, grace: 1, overdue: 1, suspended: 1, amountMinor: 10800, processingAmountMinor: 2700 });
});

test("non-GBP obligations do not inflate the GBP attention amount", () => {
  assert.equal(summarizePaymentAttention([row("due"), row("due", { currency: "USD", amount_minor: 4000 })]).amountMinor, 2700);
});

test("payment attention filters search names and venues without mixing processing into overdue", () => {
  const rows = [row("payment_pending", { display_name: "Josh Robinson", venue_name: "Carlton" }), row("overdue", { display_name: "Alex Smith", venue_name: "Rotherham", access_suspended: true })];
  assert.deepEqual(filterPaymentAttentionRows(rows, "josh", "payment_pending").map(item => item.display_name), ["Josh Robinson"]);
  assert.deepEqual(filterPaymentAttentionRows(rows, "rotherham", "suspended").map(item => item.display_name), ["Alex Smith"]);
  assert.equal(filterPaymentAttentionRows(rows, "", "due_or_overdue").length, 1);
});

test("workspace renders a direct member action and shows unavailable data separately from empty", () => {
  const component = readFileSync("components/club-payment-attention.tsx", "utf8");
  const page = readFileSync("app/club/payments/page.tsx", "utf8");
  assert.match(component, /Open member/);
  assert.match(component, /The payment status list is unavailable/);
  assert.match(component, /No open membership payment records/);
  assert.match(page, /ClubPaymentAttention/);
  assert.match(page, /club_get_madhouse_open_arrears/);
});

test("access pause and resume require confirmation and state that billing is unchanged", () => {
  const component = readFileSync("components/club-membership-access-status.tsx", "utf8");
  assert.match(component, /window\.confirm/);
  assert.match(component, /does not change paid-through dates or start, stop, or transfer a payment collection/);
});
