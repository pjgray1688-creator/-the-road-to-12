import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const migration = readFileSync("supabase/migrations/2027-03-18-membership-management-detail-occurrence-alias.sql", "utf8");

test("membership profile projection works without the optional counter-payment table", () => {
  assert.match(migration, /to_regclass\('public\.club_membership_counter_payments'\) is not null then/);
  assert.match(migration, /execute \$query\$[\s\S]*?from public\.club_membership_counter_payments/);
  assert.match(migration, /join public\.club_membership_billing_payments pay/);
  assert.match(migration, /coalesce\(pay\.occurred_at,pay\.created_at\) as occurred_at/);
  assert.match(migration, /coalesce\(pay\.receipt_date::timestamptz,pay\.occurred_at\)/);
});

test("membership detail remains tenant-scoped and checks the caller capability", () => {
  assert.match(migration, /security definer set search_path=pg_catalog,public/);
  assert.match(migration, /auth\.uid\(\) is null or not public\.club_capability_allowed\(p_organisation_id,auth\.uid\(\),'memberships\.manage'\)/);
  assert.match(migration, /where id=p_membership_id and organisation_id=p_organisation_id/);
  assert.match(migration, /where a\.membership_id=m\.id and a\.organisation_id=p_organisation_id/);
  assert.match(migration, /from public\.club_membership_billing_obligations o[\s\S]*?where o\.organisation_id=p_organisation_id and o\.membership_id=m\.id/);
  assert.match(migration, /revoke all on function public\.club_get_membership_management_detail\(uuid,uuid\) from public,anon,authenticated/);
  assert.match(migration, /grant execute on function public\.club_get_membership_management_detail\(uuid,uuid\) to authenticated/);
});
