import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";

const migration=readFileSync(new URL("../supabase/migrations/2026-12-16-madhouse-active-sports-cycle-exceptions.sql",import.meta.url),"utf8");
const acknowledgement=readFileSync(new URL("../supabase/migrations/2026-12-17-madhouse-active-sports-exception-acknowledgement.sql",import.meta.url),"utf8");
const vercel=JSON.parse(readFileSync(new URL("../vercel.json",import.meta.url),"utf8")) as {crons:Array<{path:string;schedule:string}>};
const route=readFileSync(new URL("../app/club/supplier-exceptions/page.tsx",import.meta.url),"utf8");
const importer=readFileSync(new URL("../components/club-supplier-pricing.tsx",import.meta.url),"utf8");
const home=readFileSync(new URL("../app/club/page.tsx",import.meta.url),"utf8");

test("Active Sports is configured for Tuesday midday Europe/London cycles",()=>{
 assert.match(migration,/timezone='Europe\/London',ordering_active=true,cutoff_weekday=2,cutoff_local_time='12:00',order_weekday=2/);
 assert.match(migration,/extract\(isodow from d\)::integer<>2/);
 assert.match(migration,/tm<time '12:00' or tm>=time '13:00'/);
 assert.ok(vercel.crons.some(cron=>cron.path==="/api/internal/active-sports-cycle-worker"&&cron.schedule==="0 11,12 * * 2"));
});

test("supplier exceptions come from manual imports, deduplicate by demand and retain auditable resolution",()=>{
 assert.match(importer,/Automated supplier fetching is unconfigured/);
 assert.match(migration,/demand_id uuid not null unique/);
 assert.match(migration,/sp\.availability_status in \('unavailable','out_of_stock'\)/);
 assert.match(migration,/case when p_resolve then 'resolved'/);
 assert.match(migration,/club_active_sports_stock_action_events/);
 assert.match(migration,/latest manually imported supplier catalogue/);
 assert.ok(vercel.crons.some(cron=>cron.path==="/api/internal/active-sports-stock-worker"&&cron.schedule==="0 7,8 \* \* 6"));
 assert.match(route,/Record what was discussed or the next step/);
 assert.match(route,/Agreed alternative product/);
 assert.doesNotMatch(home,/supplier stock \$\{stockActionCount === 1 \? "exception" : "exceptions"\} need action/);
 assert.match(home,/Open payment arrears/);
 assert.doesNotMatch(migration,/send.*email|stripe.*charge|cancel.*order|issue.*refund/i);
});

test("staff can acknowledge an exception once while it stays open until resolved",()=>{
 assert.match(acknowledgement,/acknowledged_at timestamptz/);
 assert.match(acknowledgement,/where id=p_action_id[\s\S]*status='open' for update/);
 assert.match(acknowledgement,/first_ack:=a\.acknowledged_at is null/);
 assert.match(acknowledgement,/event_type='acknowledged'/);
 assert.match(acknowledgement,/acknowledged_by_email/);
 assert.match(acknowledgement,/grant execute on function public\.club_acknowledge_active_sports_stock_action\(uuid,text\) to authenticated/);
 assert.match(route,/Acknowledge exception/);
 assert.match(route,/This remains open until staff resolve it/);
 assert.match(readFileSync(new URL("../app/club/products/actions.ts",import.meta.url),"utf8"),/club_acknowledge_active_sports_stock_action/);
 assert.doesNotMatch(acknowledgement,/send.*email|stripe.*charge|cancel.*order|issue.*refund|insert into public\.club_orders/i);
});
