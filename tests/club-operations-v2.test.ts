import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

test("Club operations keeps organisation context explicit and switchable", () => {
  const context = read("lib/club-server-context.ts");
  const shell = read("components/club-shell.tsx");
  assert.match(context, /contexts\.length === 1/);
  assert.match(context, /organisationId \? contexts\.find/);
  assert.doesNotMatch(context, /contexts\[0\].*organisationId/);
  assert.match(shell, /Choose organisation/);
  assert.match(shell, /router\.push\(`\/club\?org=/);
  assert.match(shell, /contexts\.length > 1/);
  assert.match(shell, /tenantMark/);
  assert.doesNotMatch(shell, />12<|className=\{styles\.mark\}/);
});

test("Club overview resolves its repository exactly once through the organisation context", () => {
  const overview = read("app/club/page.tsx");
  assert.doesNotMatch(overview, /clubRepository\(supabase\)/);
  assert.match(overview, /listClubOrganisationContexts\(supabase, user\.id\)/);
});

test("Locations management is protected at the route boundary", () => {
  const locations = read("app/club/locations/page.tsx");
  assert.match(locations, /isClubStaffRole\(context\.role\)/);
});

test("desktop Club navigation gates management destinations through resolved capabilities", () => {
  const shell = read("components/club-desktop-shell.tsx");
  assert.match(shell, /access\.finance \? \[\{ label: "Finance & sales"/);
  assert.match(shell, /access\.memberships \? \[\{ label: "Membership administration"/);
  assert.match(shell, /access\.staff \? \[\{ label: "Staff & permissions"/);
  assert.match(shell, /access\.management \|\| selected\.systemAdministrator \? <div className=\{styles\.managementGroup\}/);
  assert.match(shell, /<Link href=\{`\/club\/more\$\{q\}`\}[^>]*title="Management"/);
  assert.match(shell, /if \(!selected \|\| !operational\) return \[\] as Item\[\]/);
  assert.doesNotMatch(shell, /role === "owner" \? \[.*Management/s);
});

test("Club V2 surfaces are role-aware and organisation-scoped", () => {
  const overview = read("app/club/page.tsx");
  const directory = read("components/club-members-directory.tsx");
  const locations = read("app/club/locations/page.tsx");
  assert.match(overview, /Operational alerts/);
  assert.match(overview, /Open payment arrears/);
  assert.match(overview, /New members/);
  assert.match(overview, /No fake|No upcoming sessions are scheduled/);
  assert.match(directory, /Name, email, phone or reference/);
  assert.match(directory, /Filter (?:member )?access/);
  assert.match(directory, /Filter membership/);
  assert.match(directory, /member\.userId/);
  assert.match(locations, /resolveClubOperationalContext/);
  assert.match(locations, /active sites|Active sites/);
});

test("member profile presents operational language without narrowing home-gym access", () => {
  const profile = read("components/club-member-profile-layout.tsx");
  assert.match(profile, /CURRENT ACCESS/);
  assert.doesNotMatch(profile, /All current and future locations/);
  assert.match(profile, /Madhouse Balance/);
  assert.match(profile, /Awaiting cash verification/);
  assert.doesNotMatch(profile, /entitlement grant|RPC/);
});

test("induction schema absence is contained at the repository boundary", () => {
  const repository = read("lib/supabase-club-repository.ts");
  assert.match(repository, /induction is not installed yet; continuing without it/);
  assert.match(repository, /operation === \"get_member_induction\"/);
});

test("protected Club writes remain server/repository actions", () => {
  for (const path of ["components/club-shop.tsx", "components/club-staff-checkout.tsx", "components/club-classes.tsx"]) {
    assert.doesNotMatch(read(path), /\.from\(['"]club_/);
  }
});

test("member navigation is not rendered inside Club while remaining app-scoped", () => {
  const nav = read("components/app-nav.tsx");
  assert.match(nav, /pathname\.startsWith\("\/club"\)/);
  assert.match(nav, /label: "Home"/);
  assert.doesNotMatch(nav, /href: "\/club", label: "Club"/);
});

test("Club venue context is explicit, role-aware and preserved in navigation", () => {
  const shell = read("components/club-shell.tsx");
  assert.match(shell, /Choose operational venue/);
  assert.match(shell, /All locations/);
  assert.match(shell, /location=/);
  assert.match(shell, /locations\.filter\(location => location\.active\)/);
  assert.doesNotMatch(shell, /\["More"/);
});

test("desktop Club sidebar keeps operational destinations primary and admin destinations grouped", () => {
  const shell = read("components/club-desktop-shell.tsx");
  for (const label of ["Overview", "Members", "Classes & PT", "Shop & Stock", "Staff Operations"]) assert.match(shell, new RegExp(`label: "${label}"`));
  assert.match(shell, /managementLinks/);
  assert.match(shell, /Finance & sales/);
  assert.match(shell, /Membership administration/);
  assert.match(shell, /Glow Zone/);
});

test("desktop Club route matching keeps operational and management routes in their canonical groups", () => {
  const shell = read("components/club-desktop-shell.tsx");
  assert.match(shell, /routeInManagement = pathname\.startsWith\("\/club\/more"\)/);
  assert.match(shell, /path\.startsWith\("\/club\/classes"\)/);
  assert.match(shell, /const shopRoutes = pathname\.startsWith\("\/club\/shop"\) && !pathname\.startsWith\("\/club\/shop\/supplier-catalogue"\)/);
  assert.match(shell, /activeManagement = managementLinks\.some/);
  assert.match(shell, /access\.management/);
});

test("More and Members expose lower-frequency and lifecycle destinations", () => {
  const more = read("app/club/more/page.tsx");
  const members = read("app/club/members/page.tsx");
  assert.ok(more.includes("/club/locations"));
  assert.ok(more.includes("/club/staff"));
  assert.ok(more.includes("Venues & settings"));
  assert.ok(more.includes("Staff & permissions"));
  assert.match(members, /ClubMembersDirectory/);
  assert.match(members, /ClubMemberOnboarding/);
  assert.match(members, /redirect\("\/account/);
});

test("Overview and Payments expose operational drill-downs without duplicating systems", () => {
  const overview = read("app/club/page.tsx");
  const finance = read("app/club/payments/page.tsx");
  const transactionTables = read("components/club-finance-transaction-tables.tsx");
  const shopTabs = read("components/club-shop-tabs.tsx");
  assert.doesNotMatch(overview, /ClubMembersDirectory/);
  assert.doesNotMatch(overview, /ClubMemberOnboarding/);
  assert.match(overview, /\/club\/members/);
  assert.match(overview, /Shift actions/);
  assert.match(overview, /Upcoming Classes &amp; PT/);
  assert.doesNotMatch(overview, /Active Members|Membership Mix|Cash Declarations/);
  assert.match(finance, /title=\{attemptsOnly \? "Checkout attempts" : "Finance & sales"\}/);
  assert.match(finance, /club_order_items/);
  assert.match(transactionTables, /Checkout attempts|Transactions/);
  assert.doesNotMatch(shopTabs, />Cash<\/a>/);
});
