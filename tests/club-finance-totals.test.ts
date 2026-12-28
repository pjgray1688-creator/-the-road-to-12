import test from "node:test";
import assert from "node:assert/strict";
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

test("Finance page combines provider, R12 and recorded membership cash evidence without merchant inference", async () => {
  const page = await readFile(new URL("../app/club/payments/page.tsx", import.meta.url), "utf8");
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
