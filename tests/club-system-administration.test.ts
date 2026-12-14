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
