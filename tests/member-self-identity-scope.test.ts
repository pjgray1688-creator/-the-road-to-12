import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const sql = readFileSync("supabase/migrations/2027-03-21-member-identity-authorization-order.sql", "utf8");

test("member identity resolution permits only an active member's own identity or authorised staff lookup", () => {
  assert.match(sql, /security definer set search_path=pg_catalog,public/);
  assert.match(sql, /where organisation_id=p_organisation_id and user_id=p_user_id and active/);
  assert.match(sql, /auth\.uid\(\)<>p_user_id\s+and not public\.club_has_active_role\(p_organisation_id,array\['gym_staff','gym_admin','owner'\]\)/);
  assert.ok(sql.indexOf("auth.uid()<>p_user_id") < sql.indexOf("where organisation_id=p_organisation_id and user_id=p_user_id and active"));
  assert.match(sql, /revoke all on function public\.club_resolve_member_identity\(uuid,uuid\) from public,anon/);
  assert.match(sql, /grant execute on function public\.club_resolve_member_identity\(uuid,uuid\) to authenticated/);
});
