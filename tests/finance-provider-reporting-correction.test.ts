import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { goCardlessFinanceDateBasis, goCardlessFinancePeriodDate, historicalStripeClassification, successfulProviderPaymentMinor } from "../lib/club-provider-finance";

const read = (path: string) => readFile(new URL(`../${path}`, import.meta.url), "utf8");

test("GoCardless paid membership collections fall back to the verified scheduled charge date", () => {
  const payment = { provider_status: "paid_out", charge_date: "2026-11-20", provider_created_at: "2026-11-19T09:00:00Z", provider_status_updated_at: null };
  assert.equal(goCardlessFinancePeriodDate(payment), "2026-11-20");
  assert.equal(goCardlessFinanceDateBasis(payment), "scheduled charge date (historical reporting basis)");
  assert.equal(goCardlessFinancePeriodDate({ ...payment, provider_status_updated_at: "2026-11-21T10:30:00Z" }), "2026-11-21");
});

test("GoCardless reversals never inherit the original charge date", () => {
  for (const status of ["refunded", "partially_refunded", "charged_back"]) {
    const row = { provider_status: status, charge_date: "2026-11-20", provider_status_updated_at: null };
    assert.equal(goCardlessFinancePeriodDate(row), null);
    assert.equal(goCardlessFinanceDateBasis(row), "reversal date unavailable");
  }
  assert.equal(goCardlessFinancePeriodDate({ provider_status: "charged_back", charge_date: "2026-11-20", provider_status_updated_at: "2026-12-01T10:30:00Z" }), "2026-12-01");
});

test("only successful nonduplicate GBP provider payments count as receipts", () => {
  const rows = [
    { status: "paid_out", amount_minor: 10000, currency: "GBP" },
    { status: "failed", amount_minor: 9000, currency: "GBP" },
    { status: "paid_out", amount_minor: 5000, currency: "GBP", r12_duplicate: true },
    { status: "paid_out", amount_minor: 2500, currency: "USD" },
  ];
  assert.equal(successfulProviderPaymentMinor(rows, "gocardless"), 10000);
  assert.equal(successfulProviderPaymentMinor(undefined, "gocardless"), undefined);
});

test("historical Stripe fallback is explicitly provisional Franchise membership", () => {
  assert.equal(historicalStripeClassification({ provider_status: "succeeded", event_kind: "payment", finance_category: "unclassified", r12_duplicate: false }), "provisional_franchise_membership");
  assert.equal(historicalStripeClassification({ provider_status: "succeeded", event_kind: "payment", finance_category: "unclassified", r12_duplicate: true }), "Already recorded in R12");
  assert.equal(historicalStripeClassification({ provider_status: "failed", event_kind: "payment", finance_category: "unclassified", r12_duplicate: false }), "unclassified");
});

test("GoCardless forward migration separates charge date from reversal date and preserves duplicates", async () => {
  const [migration, manifest] = await Promise.all([
    read("supabase/migrations/2026-12-15-madhouse-finance-gocardless-charge-date-repair.sql"),
    read("supabase/deployment/2026-11-22-madhouse-launch-migrations.txt"),
  ]);
  assert.match(migration, /when t\.provider_status='paid_out'[\s\S]{0,180}coalesce\(t\.provider_status_updated_at,t\.charge_date::timestamp at time zone 'Europe\/London'\)/);
  assert.match(migration, /when t\.provider_status in \('refunded','partially_refunded','charged_back'\)\s*then t\.provider_status_updated_at/);
  assert.match(migration, /not duplicate_with_r12/);
  assert.match(migration, /provider_paid_out_without_membership_link_count/);
  assert.match(migration, /not the provider payout date or bank settlement date/);
  assert.match(migration, /provider_record_unchanged',true/);
  assert.match(migration, /v_normalized:=regexp_replace\(v_definition,'\[\[:space:\]\]\+','','g'\)/);
  assert.match(migration, /whent\.provider_statusin\(''refunded'',''partially_refunded'',''charged_back''\)thent\.provider_status_updated_at/);
  assert.ok(manifest.indexOf("2026-12-15-madhouse-finance-actual-transaction-dates.sql") < manifest.indexOf("2026-12-15-madhouse-finance-gocardless-charge-date-repair.sql"));
});
