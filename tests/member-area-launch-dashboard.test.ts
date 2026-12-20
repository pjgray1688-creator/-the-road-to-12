import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { homeMemberAreaCard } from "../lib/home-member-area";

const read = (file: string) => readFileSync(file, "utf8");

test("programme and no-programme home paths place a linked gym after greeting and before training setup", () => {
  const home = read("components/dashboard-foundation.tsx");
  const noPlan = read("components/no-programme-home.tsx");
  const shell = read("components/home-shell.tsx");
  assert.match(home, /return <>.*?today-greeting.*?member-gym-shortcut/s);
  assert.ok(noPlan.indexOf("today-greeting") < noPlan.indexOf("member-gym-shortcut"));
  assert.ok(noPlan.indexOf("member-gym-shortcut") < noPlan.indexOf("no-programme-card"));
  assert.match(shell, /if \(!hasProgramme\).*?<NoProgrammeHome \/>/s);
  assert.deepEqual(homeMemberAreaCard({ id: "gym", name: "Madhouse Gym", slug: "madhouse-gym" }).shortcuts.map(item => item.label), ["Gym Access", "Shop", "Classes"]);
});

test("Member Area renders launch actions and dashboard sections in the requested mobile order", () => {
  const hub = read("components/member-hub.tsx");
  const dashboard = hub.slice(hub.indexOf("<div className={styles.dashboard}"));
  const ordered = ["styles.brand", "styles.accessAction", "styles.primaryActions", "styles.balance", "styles.membership", "styles.classes", "styles.glow", "styles.more"];
  let previous = -1;
  for (const marker of ordered) {
    const position = dashboard.indexOf(marker);
    assert.ok(position > previous, `${marker} is in the requested sequence`);
    previous = position;
  }
  assert.match(hub, /member-hub\/schedule\?org=/);
  assert.match(hub, /member-hub\/orders\?org=/);
  assert.match(hub, /member-hub\/attendance\?org=/);
  assert.match(hub, /profile\.access\?\.permittedLocationIds/);
  assert.match(hub, /inductionNeedsAttention/);
  assert.doesNotMatch(hub, /member-hub\/profile.*home gym/i);
  assert.doesNotMatch(hub, /ownOrders|Recent orders/i);
  const dashboardStyles = read("components/member-hub-dashboard.module.css");
  assert.match(dashboardStyles, /padding-bottom: calc\(116px \+ env\(safe-area-inset-bottom\)\)/);
  assert.match(dashboardStyles, /grid-template-columns: repeat\(2,minmax\(0,1fr\)\)/);
  assert.match(dashboardStyles, /min-height: 48px/);
});

test("Account reuses the saved home gym preference and membership detail retains access and documents", () => {
  const account = read("app/account/page.tsx");
  const settings = read("components/account-home-gym-settings.tsx");
  const form = read("components/member-home-gym-form.tsx");
  const action = read("app/member-hub/profile/actions.ts");
  const profile = read("app/member-hub/profile/page.tsx");
  const memberHubApi = read("app/api/member-hub/route.ts");
  assert.match(account, /<AccountHomeGymSettings \/>/);
  assert.match(settings, /<MemberHomeGymForm/);
  assert.match(settings, /\/api\/member-hub/);
  assert.match(memberHubApi, /includeHomeGym/);
  assert.match(memberHubApi, /club_get_member_operational_profile/);
  assert.match(memberHubApi, /club_list_join_locations/);
  assert.match(form, /saveMyMadhouseHomeGymAction/);
  assert.match(action, /club_set_my_home_location_self/);
  assert.match(profile, /member-hub\/access\?org=/);
  assert.match(profile, /member-hub\/documents\?org=/);
  assert.doesNotMatch(profile, /MemberHomeGymForm/);
});
