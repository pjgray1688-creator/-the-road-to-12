import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { goCardlessFinancePeriodDate } from "../lib/club-provider-finance.ts";
const migration = readFileSync("supabase/migrations/2026-12-15-madhouse-finance-gocardless-charge-date-repair.sql", "utf8");

test("GoCardless historical payments use charge dates when provider status dates are absent", () => {
  const scheduled = goCardlessFinancePeriodDate({ provider_status: "pending_submission", charge_date: "2026-12-08",
    provider_created_at: "2026-12-02T10:00:00Z", provider_status_updated_at: "2026-12-02T10:00:00Z" });
  assert.equal(scheduled, "2026-12-08", "a future collection belongs to its scheduled collection period");
  const receivedByProvider = goCardlessFinancePeriodDate({ provider_status: "paid_out", charge_date: "2026-11-30",
    provider_created_at: "2026-11-28T10:00:00Z", provider_status_updated_at: "2026-12-03T14:00:00Z" });
  assert.equal(receivedByProvider, "2026-12-03", "provider-paid amount follows its status update date");
  assert.equal(goCardlessFinancePeriodDate({ provider_status: "paid_out", charge_date: "2026-11-30",
    provider_created_at: "2026-12-02T10:00:00Z", provider_status_updated_at: null }), "2026-11-30",
  "historical membership reporting uses the verified charge date where status time is unavailable");
  assert.equal(goCardlessFinancePeriodDate({ provider_status: "paid_out", charge_date: null,
    provider_created_at: "2026-12-02T10:00:00Z", provider_status_updated_at: null }), null,
  "provider creation/import date is never substituted for missing payment evidence");
  const noReceiptEvidence = goCardlessFinancePeriodDate({ provider_status: "confirmed", charge_date: "2026-12-03",
    provider_created_at: "2026-12-01T10:00:00Z", provider_status_updated_at: null });
  assert.equal(noReceiptEvidence, "2026-12-03", "confirmed collection is still not classified as paid out");
  assert.equal(goCardlessFinancePeriodDate({ provider_status: "confirmed", charge_date: null,
    provider_created_at: "2026-12-01T10:00:00Z", provider_status_updated_at: null }), null,
  "provider creation date is not substituted for missing charge-date evidence");
  assert.equal(goCardlessFinancePeriodDate({ provider_status: "refunded", charge_date: "2026-11-30",
    provider_created_at: "2026-12-02T10:00:00Z", provider_status_updated_at: "2026-12-05T12:30:00Z" }), "2026-12-05",
  "refunds use their own status transaction timestamp, not the original collection date");
  assert.equal(goCardlessFinancePeriodDate({ provider_status: "refunded", charge_date: "2026-11-30",
    provider_created_at: "2026-12-02T10:00:00Z", provider_status_updated_at: null }), null,
  "refunds without a transaction timestamp remain explicitly undated");
});

test("finance RPC uses charge dates only for paid collections and requires separate reversal dates", () => {
  assert.match(migration, /charge_date::timestamp at time zone 'Europe\/London'/);
  assert.match(migration, /when t\.provider_status='paid_out'[\s\S]*coalesce\(t\.provider_status_updated_at,t\.charge_date::timestamp at time zone 'Europe\/London'\)/);
  assert.match(migration, /when t\.provider_status in \('refunded','partially_refunded','charged_back'\)\s*then t\.provider_status_updated_at/);
  assert.match(migration, /provider_chargebacks_minor/);
  assert.match(migration, /provider_refunds_minor/);
  assert.match(migration, /provider_paid_out_undated_count/);
  assert.match(migration, /not the provider payout date or bank settlement date/);
});
