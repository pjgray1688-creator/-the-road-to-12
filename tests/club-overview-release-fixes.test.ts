import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
const read=(path:string)=>readFileSync(new URL(path,import.meta.url),"utf8");
test("overview exposes reviewer pending/error states and Management price-match link",()=>{
 const page=read("../app/club/page.tsx"), nav=read("../components/club-shell.tsx"), more=read("../app/club/more/page.tsx");
 assert.match(page,/priceMatchError/); assert.match(page,/Price match requests could not be loaded/); assert.match(page,/pending price match/);
 assert.match(nav,/systemAdministrator[\s\S]*Price match requests/); assert.match(more,/systemAdminContext[\s\S]*Price match requests/);
 assert.equal((page.match(/pending price match/g) ?? []).length,1,"pending price-match requests appear once on the overview");
});
test("expired membership date uses inclusive paid-through date and count/list share dashboard RPC",()=>{
 const alert=read("../app/club/operational-alerts/page.tsx"), page=read("../app/club/page.tsx"), migration=read("../supabase/migrations/2026-12-21-madhouse-expired-coverage-alerts.sql");
 assert.match(alert,/Date\.parse\(date\) - 86400000/); assert.match(page,/club_get_madhouse_operations_dashboard/);
 assert.match(alert,/club_get_madhouse_operations_dashboard/);
 assert.match(migration,/m\.status in \('active','expired','lapsed'\)/);
 assert.match(migration,/vp\.kind='membership'[\s\S]*vm\.status='active' and vm\.ended_at is null and vm\.starts_at<=now\(\)/);
 assert.match(migration,/vp\.is_lifetime or vm\.ends_at is null or vm\.ends_at>now\(\)/);
 assert.match(migration,/h\.customer_id=c\.id/); assert.match(migration,/h\.user_id=c\.user_id/);
 assert.match(migration,/distinct on \(c\.id\)/); assert.match(migration,/p\.duration_days in \(1,7\)/);
 assert.match(migration,/coalesce\(p\.duration_days,0\) not in \(1,7\)/);
 const expiredMemberships=migration.split("'expired_memberships'")[1]?.split("'expired_passes'")[0] ?? "";
 const expiredPasses=migration.split("'expired_passes'")[1]?.split("'new_customers'")[0] ?? "";
 assert.match(expiredMemberships,/m\.ended_at is null/); assert.match(expiredPasses,/m\.ended_at is null/);
 assert.doesNotMatch(migration,/and lower\(coalesce\(vp\.billing,''\)\)='recurring'/,"valid annual and lifetime contracts suppress obsolete recurring alerts");
 assert.match(migration,/m\.ends_at>=now\(\)-interval '30 days'/);
 const catalogue=read("../lib/madhouse-catalogue.ts");
 assert.match(catalogue,/name: "Gym Day Pass", kind: "membership"[\s\S]*durationDays: 1/);
 assert.match(catalogue,/name: "Week Pass", kind: "membership"[\s\S]*durationDays: 7/);
 assert.match(migration,/pg_get_functiondef/); assert.match(migration,/do \$migration\$/);
 assert.ok(migration.indexOf("execute v_def;") < migration.indexOf("v_def:=pg_get_functiondef('public.club_get_madhouse_operations_dashboard(uuid)'::regprocedure);", migration.indexOf("execute v_def;")));
 assert.ok(migration.indexOf("v_first_ended_predicate:=strpos(v_def,'m.ended_at is null');") > migration.indexOf("execute v_def;"),"postflight predicate is read from the installed replacement function");
 const registration=read("../supabase/deployment/2026-12-21-madhouse-expired-coverage-ledger-registration.sql");
 const manifest=read("../supabase/deployment/2026-11-22-madhouse-launch-migrations.txt");
 const checksum=createHash("sha256").update(migration).digest("hex");
 assert.match(registration,new RegExp(checksum));
 assert.match(manifest,/supabase\/migrations\/2026-12-21-madhouse-expired-coverage-alerts\.sql/);
 assert.match(migration,/not has_function_privilege\('authenticated','public\.club_get_madhouse_operations_dashboard/);
 assert.match(migration,/has_function_privilege\('anon','public\.club_get_madhouse_operations_dashboard/);
 assert.doesNotMatch(page,/\["expired_(?:memberships|passes)"/,"the overview must not surface generic expired contract/pass lists");
 assert.match(page,/club_list_madhouse_recent_membership_sales/);
 assert.match(page,/orders need attention/);
});
test("overview remains responsive and retains six upcoming sessions and shift actions",()=>{
 const css=read("../components/club-desktop-overview.module.css"), page=read("../app/club/page.tsx");
 assert.match(css,/@media \(max-width: 640px\)/); assert.match(page,/slice\(0, 6\)/); assert.match(page,/Shift actions/);
});
test("Club navigation preserves organisation and venue context and management link is reviewer-gated",()=>{
 const nav=read("../components/club-shell.tsx"); assert.match(nav,/const query = \(nextLocationId/); assert.match(nav,/systemAdministrator \? \[\{ label: "System Administration"[\s\S]*Price match requests/);
});
test("global Club member search is available in the shared desktop shell and retains tenant and venue",()=>{
 const shell=read("../components/club-desktop-shell.tsx"), tests=read("../tests/club-ui-micro-fixes.test.ts");
 assert.match(shell,/\{access\.members \? <div className=\{styles\.searchControl\}/);
 assert.match(shell,/name="org" value=\{selected\.organisation\.id\}/);
 assert.match(shell,/name="location" value=\{searchParams\.get\("location"\)!\}/);
 assert.match(tests,/global member search has one outside label and submits to the existing members route/);
});
