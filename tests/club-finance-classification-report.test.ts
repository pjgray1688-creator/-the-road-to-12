import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const page = readFileSync("app/club/payments/page.tsx", "utf8");

test("ordinary shop orders with missing detailed category remain in Products and Services", () => {
  assert.match(page, /categoryNetSales\(categoryRows[^\n]+nonPAndSCategories\)/);
  const migration = readFileSync("supabase/migrations/2026-12-14-madhouse-finance-classification-acceptance.sql", "utf8");
  assert.match(migration, /reporting_category set default 'other_products_services'/);
  assert.match(migration, /then 'other_products_services' else i\.reporting_category end category/);
  assert.match(migration, /day_pass','gym_day_pass/);
  assert.match(migration, /week_pass','gym_week_pass/);
  assert.match(migration, /create or replace function public\.club_list_finance_reconciliation/);
  assert.match(migration, /'category_allocations'/);
  assert.match(migration, /'unallocated_minor'/);
});

test("provider revenue is evidence-linked, deduplicated, and unresolved records stay visible", () => {
  const migration = readFileSync("supabase/migrations/2026-12-14-madhouse-finance-classification-acceptance.sql", "utf8");
  assert.match(migration, /then 'franchise_unclassified'/);
  assert.match(migration, /else 'unclassified'/);
  assert.match(migration, /where income_eligible and not source_duplicate/);
  assert.match(migration, /'total_fee_minor'/);
  assert.match(page, /Classification exceptions/);
  assert.match(page, /Total received income/);
  assert.doesNotMatch(page, /Franchise income/);
  const registration = readFileSync("supabase/deployment/2026-12-14-madhouse-final-production-ledger-registration.sql", "utf8");
  // The classification migration is already part of the deployed Production
  // baseline. The release ledger transaction must validate it there, not replay
  // or register the historical migration as a new delta.
  assert.match(registration, /Never register or replay historical finance migrations/);
  assert.doesNotMatch(registration, /2026-12-14-madhouse-finance-classification-acceptance/);
  assert.match(registration, /migration_name in \(v_name,regexp_replace/);
});
