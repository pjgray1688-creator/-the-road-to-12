import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const migration = read("../supabase/migrations/2027-04-60-madhouse-imported-recurring-renewal-attention.sql");
const normalizedMigration = migration.replace(/\s+/g, " ");
const overview = read("../app/club/page.tsx");
const list = read("../app/club/operational-alerts/page.tsx");
const payments = read("../app/club/payments/page.tsx");

test("all expired or unconfigured recurring memberships feed the same Club attention list", () => {
  assert.match(migration, /club_list_madhouse_membership_payment_attention/);
  assert.match(migration, /club_get_madhouse_open_arrears\(p_organisation_id,p_location_id\)/);
  assert.match(migration, /membership\.status='active'/);
  assert.match(migration, /membership\.ended_at is null and membership\.end_requested_at is null/);
  assert.match(migration, /product\.billing='recurring' and not product\.is_lifetime/);
  assert.match(migration, /product\.duration_days,0\) not in \(1,7\)/);
  assert.match(migration, /not exists\(select 1 from public\.club_membership_billing_arrangements arrangement/);
  assert.match(migration, /household\.paid_through_date/);
  assert.match(migration, /covered_members/);
  assert.match(overview, /club_list_madhouse_membership_payment_attention/);
  assert.match(list, /club_list_madhouse_membership_payment_attention/);
  assert.match(payments, /club_list_madhouse_membership_payment_attention/);
  assert.match(list, /Payment verification required/);
  assert.match(list, /Payment pending/);
  assert.match(list, /Payment overdue/);
  assert.match(list, /Grace expired/);
  assert.match(list, /Recurring payment arrangement missing/);
  const candidateQuery = migration.split("), uncovered as (")[1]?.split("  )\n  select coalesce(jsonb_agg(")[0] ?? "";
  assert.ok(candidateQuery, "expected the membership attention candidate query");
  assert.match(candidateQuery, /coverage_end|coverage_due_at/);
  assert.doesNotMatch(candidateQuery, /membership\.import_batch_id|membership\.import_row_id|household\.imported/);
  assert.match(normalizedMigration, /and not exists\(select 1 from public\.club_membership_legacy_payment_allocations allocated/);
});

test("renewal review never turns an export or unmatched provider row into payment/access evidence", () => {
  assert.match(normalizedMigration, /club_madhouse_has_verified_previous_period_payment\( p_organisation_id,membership\.id,selected_arrangement\.id/);
  assert.match(migration, /payment verification required; no access change made/);
  assert.match(migration, /No verified payment allocation or active recurring arrangement is recorded/);
  assert.match(migration, /current_provider_match_count>1/);
  assert.match(migration, /transaction\.customer_id=payer\.id/);
  assert.match(migration, /not coalesce\(transaction\.r12_duplicate,false\)/);
  assert.doesNotMatch(migration, /insert into public\.club_membership_billing_obligations/i);
  assert.doesNotMatch(migration, /insert into public\.club_membership_legacy_payment_allocations/i);
  assert.doesNotMatch(migration, /insert into public\.club_membership_billing_arrangements/i);
  assert.match(migration, /p_as_of<grace_until/);
});

test("covered household members remain visible without duplicating the shared contract or payment", () => {
  assert.match(migration, /household\.responsible_payer_customer_id/);
  assert.match(migration, /jsonb_agg\(jsonb_build_object\('customer_id',person\.id,'display_name',person\.display_name\)/);
  assert.match(migration, /'covered_members',uncovered\.covered_members/);
  assert.match(migration, /select distinct customer\.id as customer_id/);
  assert.match(list, /coveredNames \? `Covered: \$\{coveredNames\}`/);
});
