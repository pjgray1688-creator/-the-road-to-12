import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const migration = readFileSync("supabase/migrations/2027-04-12-madhouse-recurring-grace-lifecycle.sql", "utf8");
const schedule = JSON.parse(readFileSync("vercel.json", "utf8")) as { crons: { path: string; schedule: string }[] };
const route = readFileSync("app/api/internal/madhouse-grace-evaluation/route.ts", "utf8");

test("projection patch preserves non-Madhouse expiry and clears grace for both staff overrides", () => {
  assert.match(migration, /overdue\.state=''overdue''\)\)\)\)\) desc,/);
  assert.match(migration, /if p_organisation_id<>''fa44592a-1593-4ad3-a621-63a4a4bcbceb''::uuid then grace_until:=null; grace_eligible:=false; end if;/);
  assert.match(migration, /selected\.source=''active_staff'' then grace_until:=null; grace_eligible:=false;/);
  assert.match(migration, /replacement:=E'if is_active_staff then\\n      grace_until:=null; grace_eligible:=false;/);
  assert.match(migration, /selected\.ends_at<=now\(\) and not grace_eligible/);
});

test("daily scheduled evaluation calls the service-only idempotent arrears and recovery RPC", () => {
  assert.ok(schedule.crons.some((cron) => cron.path === "/api/internal/madhouse-grace-evaluation" && cron.schedule === "45 6 * * *"));
  assert.match(route, /verifyInternalWorkerAuth\(request, \[process\.env\.CRON_SECRET\]\)/);
  assert.match(route, /rpc\("club_evaluate_madhouse_recurring_grace"/);
  assert.match(migration, /on conflict\(arrangement_id,period_key\) do nothing/);
  assert.match(migration, /'legacy-allocation:'\|\|o\.id::text/);
  assert.match(migration, /state=case when state in \('failed','grace','retry_scheduled','overdue'\) then 'recovered' else 'paid' end/);
  assert.match(migration, /set active=false,cleared_at=p_as_of[\s\S]*obligation\.state in \('paid','recovered'\)/);
  assert.match(migration, /collection_control='external'/);
  assert.doesNotMatch(migration, /create (?:a )?payment|initiate collection/i);
});
