import test from "node:test";
import assert from "node:assert/strict";
import { stripeFinanceCategoryReceiptsMinor, stripeFinanceCategoryRefundsMinor } from "@/lib/club-provider-finance";
import { attributedProviderReceiptsMinor, recordedCustomerPaymentsMinor } from "@/lib/club-finance-totals";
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

test("December income components reconcile using latest provider and manual receipt evidence", () => {
  const providerReceiptsMinor = attributedProviderReceiptsMinor({ stripeReceiptsMinor: 235538, goCardlessReceiptsMinor: 273398, venueScoped: false });
  assert.equal(recordedCustomerPaymentsMinor({ providerReceiptsMinor, membershipCashReceiptsMinor: 78500, r12ReceiptsMinor: 100 }), 587536);
  assert.equal(587536 - 569546, 17990, "the previously excluded ten receipts are recovered by the authoritative Stripe projection");
});

test("venue totals exclude organisation-wide Stripe receipts without verified venue attribution", () => {
  assert.equal(attributedProviderReceiptsMinor({ stripeReceiptsMinor: 235538, goCardlessReceiptsMinor: 273398, venueScoped: true }), 273398);
  assert.equal(attributedProviderReceiptsMinor({ stripeReceiptsMinor: 235538, goCardlessReceiptsMinor: undefined, venueScoped: true }), undefined);
  assert.equal(attributedProviderReceiptsMinor({ stripeReceiptsMinor: undefined, goCardlessReceiptsMinor: 273398, venueScoped: true }), 273398, "missing organisation-wide Stripe data does not prevent a complete source-scoped venue projection");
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

test("Stripe refund projection includes authoritative R12 membership refunds once", () => {
  const categories = [
    { category: "franchise_refund_unallocated", provider_account_key: "madhouse_franchise", event_kind: "refund", count: 1, amount_minor: -2200, currency: "GBP" },
    { category: "franchise_refund_unallocated", provider_account_key: "madhouse_franchise", event_kind: "refund", count: 1, amount_minor: -17990, currency: "GBP" },
    { category: "franchise_refund_unallocated", provider_account_key: "madhouse_franchise", event_kind: "refund", count: 1, amount_minor: -900, currency: "USD" },
  ];
  const statuses = [
    { status: "succeeded", event_kind: "refund", amount_minor: 2200, currency: "GBP", r12_duplicate: false },
    { status: "succeeded", event_kind: "refund", amount_minor: 17990, currency: "GBP", r12_duplicate: true },
  ];
  assert.equal(stripeFinanceCategoryRefundsMinor(categories, statuses), 20190);
  assert.equal(stripeFinanceCategoryRefundsMinor([], [{ status: "succeeded", event_kind: "refund", amount_minor: 2200, currency: "GBP" }]), undefined);
  assert.equal(stripeFinanceCategoryRefundsMinor(undefined, statuses), undefined);
});

test("Finance page combines provider, R12 and recorded membership cash evidence without merchant inference", async () => {
  const page = await readFile(new URL("../app/club/payments/page.tsx", import.meta.url), "utf8");
  assert.match(page, /stripeFinanceCategoryReceiptsMinor\(\s*stripePayload\.counts_by_finance_category,\s*stripePayload\.counts_by_status\?/);
  assert.match(page, /attributedProviderReceiptsMinor\(\{stripeReceiptsMinor:stripeSuccessfulPaymentsMinor,goCardlessReceiptsMinor:goCardlessPaidOutMinor,venueScoped:Boolean\(locationId\)\}\)/);
  assert.match(page, /stripeFinanceCategoryRefundsMinor\(/);
  assert.match(page, /organisation-wide Stripe receipts are excluded from this venue total because no verified venue attribution is available/);
  assert.match(page, /const allRefundMinor = locationId/);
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
