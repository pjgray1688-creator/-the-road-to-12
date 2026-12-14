import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { isMadhouseSystemAdministrator, MADHOUSE_SYSTEM_ADMIN_ORGANISATION_ID } from "@/lib/club-system-administration";

test("restricted Madhouse system administration is bound to the two verified identities and one organisation", () => {
  assert.equal(isMadhouseSystemAdministrator("db8c0932-ec65-40c7-b054-05b820078e5c", MADHOUSE_SYSTEM_ADMIN_ORGANISATION_ID), true);
  assert.equal(isMadhouseSystemAdministrator("97e7b69f-ce77-4256-8f4c-5ed77b4a7e84", MADHOUSE_SYSTEM_ADMIN_ORGANISATION_ID), true);
  assert.equal(isMadhouseSystemAdministrator("97e7b69f-ce77-4256-8f4c-5ed77b4a7e84", "another-org"), false);
  assert.equal(isMadhouseSystemAdministrator("00000000-0000-0000-0000-000000000000", MADHOUSE_SYSTEM_ADMIN_ORGANISATION_ID), false);
});

test("named admins receive Management navigation while other gym roles do not inherit it", () => {
  const nav = readFileSync("components/club-shell.tsx", "utf8");
  const home = readFileSync("app/club/page.tsx", "utf8");
  const management = readFileSync("app/club/more/page.tsx", "utf8");
  assert.match(nav, /\(navigation\?\.management \?\? false\) \|\| systemAdministrator/);
  assert.match(home, /systemAdministrator=\{Boolean\(systemAdminContext\)\}/);
  assert.match(management, /!context\.navigation\.management && !systemAdminContext/);
  assert.match(management, /systemAdministrator=\{Boolean\(systemAdminContext\)\}/);
  assert.match(readFileSync("lib/club-system-administration.ts", "utf8"), /\["owner", "gym_admin", "gym_staff", "trainer"\]\.includes\(context\.role\)/);
});

test("System Administration is a silent, identity-verified destination at the end of Management", () => {
  const layout = readFileSync("app/club/layout.tsx", "utf8");
  const shell = readFileSync("components/club-desktop-shell.tsx", "utf8");
  const page = readFileSync("app/club/management/system-administration/page.tsx", "utf8");
  const management = readFileSync("app/club/more/page.tsx", "utf8");
  assert.match(layout, /resolveMadhouseSystemAdministratorContext\(client,user,context\.organisation\.id\)/);
  assert.match(shell, /selected\.systemAdministrator/);
  assert.match(shell, /pathname\.startsWith\("\/club\/management\/system-administration"\)/);
  assert.match(shell, /\["System Administration", "system-administration"/);
  assert.match(management, /club-system-admin-entry/);
  assert.ok(management.indexOf("club-management-groups") < management.indexOf("club-system-admin-entry"));
  assert.match(page, /if \(!context\) notFound\(\)/);
  assert.doesNotMatch(page, /Restricted to Peter|Open restricted tools|SYSTEM ADMINISTRATION/);
});

test("Madhouse technical import and station controls are kept out of ordinary navigation", () => {
  const shell = readFileSync("components/club-desktop-shell.tsx", "utf8");
  const more = readFileSync("app/club/more/page.tsx", "utf8");
  const systemAdmin = readFileSync("app/club/management/system-administration/page.tsx", "utf8");
  assert.match(shell, /access\.memberImports && selected\.organisation\.slug !== "madhouse-gym"/);
  assert.match(shell, /access\.suppliers && selected\.organisation\.slug !== "madhouse-gym"/);
  assert.match(shell, /access\.stationAdmin && selected\.organisation\.slug !== "madhouse-gym"/);
  assert.match(systemAdmin, /Supplier catalogue imports/);
  assert.match(systemAdmin, /Legacy membership imports/);
  assert.match(systemAdmin, /Email templates and delivery tests/);
  assert.match(systemAdmin, /Door hardware configuration/);
  assert.doesNotMatch(more, /Active Sports stock exception history/);
});
