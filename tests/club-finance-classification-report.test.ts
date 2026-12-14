import assert from "node:assert/strict";
import { createHash } from "node:crypto";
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
  assert.match(page, /Unresolved provider income/);
  assert.match(page, /Verified business income/);
  const registration = readFileSync("supabase/deployment/2026-12-14-madhouse-finance-classification-ledger-registration.sql", "utf8");
  const checksum = createHash("sha256").update(migration).digest("hex");
  assert.match(registration, new RegExp(`supabase/migrations/2026-12-14-madhouse-finance-classification-acceptance\\.sql'[\\s\\S]*?'${checksum}'`));
  assert.match(registration, /migration_name in \(full_name,bare_name\)/);
});
