import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

test("Production access diagnostic is read only and reports only venue-level eligibility counts", () => {
  const sql = readFileSync("supabase/diagnostics/madhouse-member-access-eligibility-read-only.sql", "utf8");
  assert.match(sql, /set transaction read only/i);
  assert.match(sql, /club_check_member_location_access/);
  assert.match(sql, /count\(distinct user_id\)/i);
  assert.match(sql, /eligibility_reason/);
  assert.doesNotMatch(sql, /\b(insert|update|delete|grant|revoke)\s+/i);
  const output = sql.slice(sql.lastIndexOf("\nselect location_name"), sql.lastIndexOf("\nrollback"));
  assert.match(output, /select location_name,[\s\S]*count\(distinct user_id\)::bigint member_count[\s\S]*order by location_name,eligibility_reason;/i);
  assert.doesNotMatch(output, /select\s+(?:email|display_name|user_id|customer_id)\b/i);
  assert.match(sql, /<active-madhouse-manager-auth-uuid>/);
});

test("invitation eligibility diagnostic is read only and emits aggregate-only results", () => {
  const sql = readFileSync("supabase/diagnostics/madhouse-zero-eligible-invitation-breakdown.sql", "utf8");
  assert.match(sql, /set transaction read only/i);
  assert.match(sql, /Currently eligible by deployed classifier/);
  assert.match(sql, /Potential staff-review candidates/);
  assert.match(sql, /select metric,affected_active_customers,distinct_emails/);
  assert.doesNotMatch(sql, /\b(insert|update|delete|grant|revoke)\s+/i);
});
