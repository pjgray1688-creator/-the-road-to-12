import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const migrationPath = "supabase/migrations/2026-12-14-madhouse-system-administrator-database-guard.sql";
const migration = readFileSync(migrationPath, "utf8");
const launchManifest = readFileSync("supabase/deployment/2026-11-22-madhouse-launch-migrations.txt", "utf8");
const deploymentRunner = readFileSync("scripts/apply-madhouse-schema.sh", "utf8");

test("Madhouse system administration capability is identity-restricted at the database RPC boundary", () => {
  assert.match(migration, /fa44592a-1593-4ad3-a621-63a4a4bcbceb/);
  assert.match(migration, /db8c0932-ec65-40c7-b054-05b820078e5c/);
  assert.match(migration, /97e7b69f-ce77-4256-8f4c-5ed77b4a7e84/);
  assert.match(migration, /p_capability in\s*\('members\.import','supplier\.catalogue_manage'\)/);
  assert.match(migration, /p_capability = any\(public\.club_capabilities_for_role\(m\.role\)\)/);
  assert.match(migration, /o\.decision = 'deny'/);
  assert.match(migration, /auth\.uid\(\) = p_user_id/);
  assert.match(migration, /create or replace function public\.club_madhouse_system_administrator_allowed/);
  assert.match(migration, /club_register_shared_station_before_madhouse_system_admin/);
  assert.match(migration, /club_set_commerce_stripe_route_before_madhouse_system_admin/);
  assert.match(migration, /club_get_my_stripe_live_test_run_before_madhouse_system_admin/);
  assert.match(migration, /grant execute on function public\.club_capability_allowed\(uuid,uuid,text\) to authenticated/i);
  assert.ok(launchManifest.includes(`${migrationPath}\n`), "deployment manifest must include the guard migration");
  assert.ok(launchManifest.indexOf(migrationPath) > launchManifest.indexOf("supabase/migrations/2027-01-19-controlled-stripe-live-test-admins.sql"), "guard must follow every RPC prerequisite");
  assert.match(deploymentRunner, /2026-12-14-madhouse-system-administrator-database-guard\.sql/);
});
