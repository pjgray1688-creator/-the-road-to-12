import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { goCardlessFinancePeriodDate } from "../lib/club-provider-finance.ts";
const migration = readFileSync("supabase/migrations/2026-12-14-madhouse-finance-classification-acceptance.sql", "utf8");

test("GoCardless schedule, creation and provider-paid dates retain distinct period semantics", () => {
  const scheduled = goCardlessFinancePeriodDate({ provider_status: "pending_submission", charge_date: "2026-12-08",
    provider_created_at: "2026-12-02T10:00:00Z", provider_status_updated_at: "2026-12-02T10:00:00Z" });
  assert.equal(scheduled, "2026-12-08", "a future collection belongs to its scheduled collection period");
  const receivedByProvider = goCardlessFinancePeriodDate({ provider_status: "paid_out", charge_date: "2026-11-30",
    provider_created_at: "2026-11-28T10:00:00Z", provider_status_updated_at: "2026-12-03T14:00:00Z" });
  assert.equal(receivedByProvider, "2026-12-03", "provider-paid amount follows its status update date");
  assert.equal(goCardlessFinancePeriodDate({ provider_status: "paid_out", charge_date: "2026-11-30",
    provider_created_at: "2026-12-02T10:00:00Z", provider_status_updated_at: null }), "2026-11-30",
  "the provider's verified payment date is valid when the update timestamp is absent");
  assert.equal(goCardlessFinancePeriodDate({ provider_status: "paid_out", charge_date: null,
    provider_created_at: "2026-12-02T10:00:00Z", provider_status_updated_at: null }), null,
  "provider creation/import date is never substituted for missing payment evidence");
  const noReceiptEvidence = goCardlessFinancePeriodDate({ provider_status: "confirmed", charge_date: "2026-12-03",
    provider_created_at: "2026-12-01T10:00:00Z", provider_status_updated_at: null });
  assert.equal(noReceiptEvidence, "2026-12-03", "confirmed collection is still not classified as paid out");
  assert.equal(goCardlessFinancePeriodDate({ provider_status: "confirmed", charge_date: null,
    provider_created_at: "2026-12-01T10:00:00Z", provider_status_updated_at: null }), null,
  "provider creation date is not substituted for missing charge-date evidence");
});

test("GoCardless finance RPC falls back to verified charge date and does not use import dates as paid dates", () => {
  assert.match(migration, /charge_date::timestamp at time zone 'Europe\/London'/);
  assert.match(migration, /window_from:=p_from;\s*window_to:=p_to;/);
  assert.match(migration, /provider_status='paid_out'\s+then coalesce\(t\.provider_status_updated_at,t\.charge_date::timestamp at time zone 'Europe\/London'\)/);
  assert.match(migration, /r12_membership_paid_minor/);
  assert.match(migration, /provider_paid_out_undated_count/);
  assert.match(migration, /Records without these dates are excluded from dated totals/);
  assert.match(migration, /Provider-paid status does not verify bank settlement/);
});
