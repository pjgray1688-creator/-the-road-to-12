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

test("verified recorded membership cash is added to provider and commerce receipts", () => {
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
  assert.match(page, /Historical merchant routing does not establish payment purpose/);
  assert.match(page, /providerHistoryExpected>providerHistoryLoaded/);
  assert.match(page, /refundMinor:reversal\?row\.amount_minor:0/);
});

test("membership cash Finance RPC is read-only, Finance-scoped, and uses actual receipt evidence", async () => {
  const migrationPath = new URL("../supabase/migrations/2026-12-15-madhouse-finance-membership-cash-history.sql", import.meta.url);
  const [sql, registration, manifest] = await Promise.all([
    readFile(migrationPath, "utf8"),
    readFile(new URL("../supabase/deployment/2026-12-15-madhouse-finance-membership-cash-history-registration.sql", import.meta.url), "utf8"),
    readFile(new URL("../supabase/deployment/2026-11-22-madhouse-launch-migrations.txt", import.meta.url), "utf8"),
  ]);
  assert.match(sql, /club_capability_allowed\(p_organisation_id,auth\.uid\(\),'finance\.view'\)/);
  assert.match(sql, /payment_method_family='cash'/);
  assert.match(sql, /cp\.state='confirmed' and cp\.reconciliation_state='verified'/);
  assert.match(sql, /cp\.payment_received_at/);
  assert.match(sql, /revoke all on function public\.club_list_finance_membership_cash_receipts_secure/);
  assert.match(sql, /grant execute on function public\.club_list_finance_membership_cash_receipts_secure[^;]+ to authenticated/);
  assert.doesNotMatch(sql, /update public\.|insert into public\.|delete from public\./i);
  const checksum = createHash("sha256").update(sql).digest("hex");
  assert.match(registration, new RegExp(checksum));
  assert.match(manifest, /2026-12-15-madhouse-finance-membership-cash-history\.sql/);
});
