import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";

const sql = readFileSync("supabase/migrations/2026-12-21-madhouse-current-membership-selection.sql", "utf8");
const hub = readFileSync("components/member-hub.tsx", "utf8");
const registration = readFileSync("supabase/deployment/2026-12-21-madhouse-current-membership-selection-ledger-registration.sql", "utf8");

test("Member Area and Club summaries rank current valid coverage ahead of historical rows", () => {
  assert.match(hub, /selectMemberMembership\(item\.profile\.memberships, undefined, projectedMembershipId\)/);
  assert.equal((sql.match(/order by \((?:ms|m)\.status='active' and (?:ms|m)\.starts_at<=now\(\) and \((?:ms|m)\.ends_at is null or (?:ms|m)\.ends_at>now\(\)\)\) desc/g) ?? []).length, 3);
  assert.match(sql, /create or replace function public\.club_list_member_summaries/);
  assert.match(sql, /create or replace function public\.club_list_unlinked_membership_customers/);
  assert.match(sql, /create or replace function public\.club_list_member_directory_access_facts/);
});

test("current-membership summary keeps tenant authorization, synthetic isolation and private RPC access", () => {
  assert.match(sql, /club_has_active_role\(p_organisation_id,array\['gym_staff','gym_admin','owner'\]\)/);
  assert.match(sql, /club_capability_allowed\(p_organisation_id,auth\.uid\(\),'members\.view'\)/);
  assert.match(sql, /not coalesce\(c\.acceptance_test,false\)/);
  assert.match(sql, /revoke all on function public\.club_list_member_summaries\(uuid\),public\.club_list_unlinked_membership_customers\(uuid\),public\.club_list_member_directory_access_facts\(uuid\) from public,anon/);
  assert.match(sql, /grant execute on function public\.club_list_member_summaries\(uuid\),public\.club_list_unlinked_membership_customers\(uuid\),public\.club_list_member_directory_access_facts\(uuid\) to authenticated/);
});

test("current-membership migration registration matches the exact source checksum and full path", () => {
  const checksum = createHash("sha256").update(sql).digest("hex");
  assert.match(registration, new RegExp(`v_checksum constant text:='${checksum}'`));
  assert.match(registration, /v_name constant text:='supabase\/migrations\/2026-12-21-madhouse-current-membership-selection\.sql'/);
});
