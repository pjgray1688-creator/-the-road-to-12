import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
const read=(path:string)=>readFileSync(new URL(path,import.meta.url),"utf8");
test("overview shows exactly four operational categories with permission-aware unavailable counts",()=>{
 const page=read("../app/club/page.tsx"), nav=read("../components/club-shell.tsx"), more=read("../app/club/more/page.tsx");
 assert.match(page,/priceMatchError/); assert.match(page,/unavailable: !systemAdministrator \|\| !context\.navigation\.finance \|\| priceMatchError/);
 assert.match(page,/Payment & renewal attention/); assert.match(page,/New members · last 7 days/); assert.match(page,/Outstanding orders/); assert.match(page,/Sales price checks/);
 assert.match(page,/club_list_price_match_requests/); assert.match(page,/href: `\/club\/price-matches/);
 assert.doesNotMatch(page,/expired_memberships|expired_passes|new_customers|accounts_missing/);
 assert.match(nav,/systemAdministrator[\s\S]*Price match requests/); assert.match(more,/systemAdminContext[\s\S]*Price match requests/);
});
test("arrears details expose grace, due, and access facts without false zeros",()=>{
 const alert=read("../app/club/operational-alerts/page.tsx"), page=read("../app/club/page.tsx"), migration=read("../supabase/migrations/2027-04-13-madhouse-four-category-operations-dashboard.sql"), lifecycle=read("../supabase/migrations/2027-04-12-madhouse-recurring-grace-lifecycle.sql");
 assert.match(alert,/grace_category/); assert.match(alert,/grace_expires_at/); assert.match(alert,/This list could not be loaded/);
 assert.match(page,/club_list_madhouse_membership_payment_attention/); assert.match(page,/club_list_madhouse_recent_membership_sales/);
 assert.match(page,/club_management_list_orders_secure/); assert.match(page,/club_list_price_match_requests/);
 assert.match(migration,/grace_category/); assert.match(migration,/customer\.acceptance_test is not true/);
 assert.match(lifecycle,/review_pending and not prior_paid/); assert.match(lifecycle,/Provider payment evidence is awaiting membership review/);
 const sales=read("../supabase/migrations/2027-04-11-madhouse-dashboard-membership-sales.sql");
 assert.match(sales,/m\.source in \('purchase','member_join'\)/); assert.match(sales,/m\.assignment_idempotency_key='join:'\|\|j\.id/);
 assert.match(sales,/m\.import_batch_id is null and m\.import_row_id is null/);
 assert.match(page,/unavailable \? "—" : item\.count/);
 assert.doesNotMatch(page,/expired_memberships|expired_passes|new_customers|accounts_missing/);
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
