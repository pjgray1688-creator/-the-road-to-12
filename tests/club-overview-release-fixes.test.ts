import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
const read=(path:string)=>readFileSync(new URL(path,import.meta.url),"utf8");
test("overview exposes reviewer pending/error states and Management price-match link",()=>{
 const page=read("../app/club/page.tsx"), nav=read("../components/club-shell.tsx"), more=read("../app/club/more/page.tsx");
 assert.match(page,/priceMatchError/); assert.match(page,/Price match requests could not be loaded/); assert.match(page,/pending price match/);
 assert.match(nav,/systemAdministrator[\s\S]*Price match requests/); assert.match(more,/systemAdminContext[\s\S]*Price match requests/);
});
test("expired membership date uses inclusive paid-through date and count/list share dashboard RPC",()=>{
 const alert=read("../app/club/operational-alerts/page.tsx"), page=read("../app/club/page.tsx");
 assert.match(alert,/Date\.parse\(date\) - 86400000/); assert.match(page,/club_get_madhouse_operations_dashboard/);
 assert.match(alert,/club_get_madhouse_operations_dashboard/);
});
test("overview remains responsive and retains six upcoming sessions and shift actions",()=>{
 const css=read("../components/club-desktop-overview.module.css"), page=read("../app/club/page.tsx");
 assert.match(css,/@media \(max-width: 640px\)/); assert.match(page,/slice\(0, 6\)/); assert.match(page,/Shift actions/);
});
test("Club navigation preserves organisation and venue context and management link is reviewer-gated",()=>{
 const nav=read("../components/club-shell.tsx"); assert.match(nav,/const query = \(nextLocationId/); assert.match(nav,/systemAdministrator \? \[\{ label: "System Administration"[\s\S]*Price match requests/);
});
