import test from "node:test";
import assert from "node:assert/strict";
import { stripeFinanceCategoryReceiptsMinor } from "@/lib/club-provider-finance";
import { recordedCustomerPaymentsMinor } from "@/lib/club-finance-totals";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";

test("recorded customer payments include each distinct successful source", () => {
  assert.equal(recordedCustomerPaymentsMinor({
    providerReceiptsMinor: 300848,
    r12ReceiptsMinor: 100,
    membershipCashReceiptsMinor: 0,
  }), 300948);
});

test("recorded billing cash settlements are added to provider and commerce receipts", () => {
  assert.equal(recordedCustomerPaymentsMinor({
    providerReceiptsMinor: 10000,
    r12ReceiptsMinor: 2000,
    membershipCashReceiptsMinor: 5000,
  }), 17000);
});

test("incomplete provider or R12 source does not become a misleading total", () => {
  assert.equal(recordedCustomerPaymentsMinor({ providerReceiptsMinor: 1000 }), undefined);
});

test("Stripe receipt projection counts deduplicated provider receipts plus authoritative R12 joining and recurring receipts once", () => {
  const categories = [
    { category: "franchise_monthly_membership", provider_account_key: "madhouse_franchise", event_kind: "payment", count: 11, amount_minor: 584438, currency: "GBP" },
    { category: "other_products_services", provider_account_key: "madhouse_products_services", event_kind: "payment", count: 1, amount_minor: 100, currency: "GBP" },
    { category: "franchise_refund_unallocated", provider_account_key: "madhouse_franchise", event_kind: "refund", count: 1, amount_minor: -1000, currency: "GBP" },
    { category: "products_services", provider_account_key: "madhouse_products_services", event_kind: "payment", count: 1, amount_minor: 2500, currency: "USD" },
  ];
  const stripeReceipts = stripeFinanceCategoryReceiptsMinor(categories);
  assert.equal(stripeReceipts, 584538);
  assert.equal(stripeReceipts! - 571045, 13493, "the historical December checkpoint is reconciled from category receipts, not a balancing entry");
  assert.equal(recordedCustomerPaymentsMinor({ providerReceiptsMinor: stripeReceipts, r12ReceiptsMinor: 0, membershipCashReceiptsMinor: 0 }), 584538);
});

test("Stripe receipt projection fails closed for incomplete evidence and excludes non-GBP and refund rows", () => {
  assert.equal(stripeFinanceCategoryReceiptsMinor(undefined), undefined);
  assert.equal(stripeFinanceCategoryReceiptsMinor([{ category: "membership", provider_account_key: "madhouse_franchise", event_kind: "payment", count: 1, amount_minor: Number.NaN, currency: "GBP" }]), undefined);
  assert.equal(stripeFinanceCategoryReceiptsMinor([{ category: "products_services", provider_account_key: "madhouse_products_services", event_kind: "payment", count: 1, amount_minor: 1000, currency: "USD" }]), 0);
  assert.equal(stripeFinanceCategoryReceiptsMinor([], [{ status: "succeeded", event_kind: "payment", amount_minor: 1499, currency: "GBP" }]), undefined);
  assert.equal(stripeFinanceCategoryReceiptsMinor([], [{ status: "succeeded", event_kind: "payment", amount_minor: 1499, currency: "GBP", r12_duplicate: true }]), 0);
});

test("Finance page combines provider, R12 and recorded membership cash evidence without merchant inference", async () => {
  const page = await readFile(new URL("../app/club/payments/page.tsx", import.meta.url), "utf8");
  assert.match(page, /stripeFinanceCategoryReceiptsMinor\(\s*stripePayload\.counts_by_finance_category,\s*stripePayload\.counts_by_status\?/);
  assert.match(page, /providerReceiptsMinor:successfulProviderTotalMinor,r12ReceiptsMinor:commercePaymentSummary\?\.receivedMinor/);
  assert.match(page, /club_list_finance_membership_cash_receipts_secure/);
  assert.match(page, /Receiving account identifies the merchant route; it does not determine revenue category/);
  assert.match(page, /providerHistoryExpected>providerHistoryLoaded/);
  assert.match(page, /refundMinor:reversal\?row\.amount_minor:0/);
});

test("membership cash Finance RPC uses the deployed settlement schema and exact receipt evidence", async () => {
  const migrationPath = new URL("../supabase/migrations/2026-12-15-madhouse-finance-membership-cash-history.sql", import.meta.url);
  const [sql, registration, manifest] = await Promise.all([
    readFile(migrationPath, "utf8"),
    readFile(new URL("../supabase/deployment/2026-12-15-madhouse-finance-membership-cash-history-registration.sql", import.meta.url), "utf8"),
    readFile(new URL("../supabase/deployment/2026-11-22-madhouse-launch-migrations.txt", import.meta.url), "utf8"),
  ]);
  assert.match(sql, /club_capability_allowed\(p_organisation_id,auth\.uid\(\),'finance\.view'\)/);
  assert.match(sql, /payment_method_family='cash'/);
  assert.match(sql, /o\.state in \('paid','recovered'\)/);
  assert.match(sql, /bp\.provider_reference like 'staff-cash:%'/);
  assert.match(sql, /bp\.occurred_at as finance_date/);
  assert.match(sql, /p_limit is null or p_limit<1 or p_limit>3000/);
  assert.doesNotMatch(sql, /club_membership_counter_payments|receipt_date|verification_note/i);
  assert.match(sql, /public\.club_location_authorized\(p_organisation_id,l\.id\)/);
  assert.match(sql, /public\.club_has_active_role\(p_organisation_id,array\['owner','gym_admin'\]\)/);
  assert.match(sql, /revoke all on function public\.club_list_finance_membership_cash_receipts_secure/);
  assert.match(sql, /grant execute on function public\.club_list_finance_membership_cash_receipts_secure[^;]+ to authenticated/);
  assert.match(sql, /a\.grantee=0 and a\.privilege_type='EXECUTE'/);
  assert.doesNotMatch(sql, /update public\.|insert into public\.|delete from public\./i);
  assert.match(sql, /Required Finance cash-history column public\.%\.% is missing/);
  assert.match(sql, /Required Finance cash-history function % is missing/);
  assert.match(registration, /where migration_name in \(v_name,v_bare\) and checksum is distinct from v_checksum/);
  assert.match(registration, /a\.grantee=0 and a\.privilege_type='EXECUTE'/);
  const checksum = createHash("sha256").update(sql).digest("hex");
  assert.match(registration, new RegExp(checksum));
  assert.ok(manifest.indexOf("2026-10-05-club-membership-cash-settlement.sql") < manifest.indexOf("2026-12-15-madhouse-finance-membership-cash-history.sql"));
  assert.match(manifest, /2026-12-15-madhouse-finance-membership-cash-history\.sql/);
});
