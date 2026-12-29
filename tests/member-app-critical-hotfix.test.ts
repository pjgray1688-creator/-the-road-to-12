import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import test from "node:test";
import { MemberNotificationNavLink } from "../components/member-notification-centre";
import { memberMembershipDisplayStatus, mergeCanonicalMemberAccess, selectMemberMembership } from "../lib/member-membership-selection";
import { splitMemberProfileMemberships } from "../lib/member-profile-view";
import { matchesClubMemberDirectoryFilters } from "../lib/club-member-directory";
import { MADHOUSE_READINESS_QUESTIONS } from "../lib/madhouse-health-screening-content";
import { parseMadhouseScreeningAnswers } from "../lib/madhouse-screening-submission";

const read = (path: string) => readFileSync(path, "utf8");

test("canonical lifetime projection remains current in membership selection and management", () => {
  const lifetime = { id: "golden", productId: "ticket", productName: "Golden Ticket", status: "lifetime", startsAt: "2026-01-01T00:00:00Z", endsAt: "2026-01-02T00:00:00Z" };
  const selected = selectMemberMembership([lifetime], new Date("2026-12-28T12:00:00Z"), "golden");
  assert.equal(selected?.id, "golden");
  assert.equal(memberMembershipDisplayStatus(lifetime, new Date("2026-12-28T12:00:00Z"), true), "active");
  assert.deepEqual(splitMemberProfileMemberships([lifetime]).current.map(item => item.id), ["golden"]);
  assert.deepEqual(splitMemberProfileMemberships([lifetime]).past, []);
  const profile = read("app/member-hub/profile/page.tsx");
  assert.match(profile, /item\.status === "active" \|\| item\.status === "lifetime" \? styles\.active/);
  assert.match(profile, /item\.status === "lifetime" \? " · Lifetime membership"/);
});

test("notification bell renders an inbox link and canonical access merge keeps permitted venues", () => {
  const bell = renderToStaticMarkup(createElement(MemberNotificationNavLink, { href: "/member-hub/notifications" }));
  const home = read("components/member-hub.tsx");
  assert.match(bell, /href="\/member-hub\/notifications"/);
  assert.match(bell, /aria-label="Notifications/);
  assert.match(home, /MemberNotificationNavLink href="\/member-hub\/notifications"/);
  const access = mergeCanonicalMemberAccess({ state: "needs_attention", policy: "selected_locations", permittedLocationIds: ["rotherham", "carlton"] }, { state: "active", membershipId: "golden" });
  assert.equal(access.state, "active");
  assert.deepEqual(access.permittedLocationIds, ["rotherham", "carlton"]);
});

test("repeat screening constructs the server's yes/no/unsure contract and rejects legacy booleans", () => {
  const answers = Object.fromEntries(MADHOUSE_READINESS_QUESTIONS.map(question => [question.key, "no"]));
  const parsed = parseMadhouseScreeningAnswers(answers);
  assert.ok(parsed);
  assert.deepEqual(Object.values(parsed), Array(MADHOUSE_READINESS_QUESTIONS.length).fill("no"));
  assert.equal(parseMadhouseScreeningAnswers(Object.fromEntries(MADHOUSE_READINESS_QUESTIONS.map(question => [question.key, false]))), undefined);
  assert.equal(parseMadhouseScreeningAnswers({ ...answers, unexpected: "yes" }), undefined);
});

test("screening success requires a persisted matching record and revalidates the Member page", () => {
  const action = read("app/club/join/actions.ts");
  const body = action.slice(action.indexOf("export async function startMadhouseRepeatPassAction"), action.indexOf("type ProviderContext"));
  assert.match(body, /\.select\("id,circumstances_changed,screening_version_id,declaration_version_id"\)\.maybeSingle\(\)/);
  assert.match(body, /verifiedRecord\.screening_version_id!==screening\.id/);
  assert.match(body, /revalidatePath\("\/member-hub\/profile"\)/);
  const ui = read("components/madhouse-repeat-pass-purchase.tsx");
  assert.match(ui, /answers:parsedAnswers/);
  assert.match(ui, /router\.refresh\(\)/);
  assert.match(ui, /idempotencyKey\.current\?\?=crypto\.randomUUID\(\)/);
});

test("profile DOB migration adds only the existing customer field to the secure profile response", () => {
  const migration = read("supabase/migrations/2027-04-37-member-profile-date-of-birth.sql");
  assert.match(migration, /pg_get_functiondef\('public\.club_get_member_operational_profile\(uuid,uuid\)'::regprocedure\)/);
  assert.match(migration, /date_of_birth'',case when p_organisation_id=.*auth\.uid\(\)=p_user_id then c\.date_of_birth end/);
  assert.match(migration, /raise exception 'Member profile customer response changed'/);
  assert.doesNotMatch(migration, /update public\.club_customers|alter table public\.club_customers/i);
});

test("saved DOB is read-first and completed screening replaces the form", () => {
  const dob = read("components/member-date-of-birth-form.tsx");
  assert.match(dob, /if \(current && !editing\)/);
  assert.match(dob, /Date of birth/);
  assert.match(dob, />Edit</);
  const screening = read("components/madhouse-repeat-pass-purchase.tsx");
  assert.match(screening, /if\(completed\)return <section/);
  assert.match(screening, /aria-live="polite"/);
});

test("member directory global search includes cancelled and expired rows while empty browsing remains Active", () => {
  const common = { displayName: "Sam Tolley", ref: "MAD10638", imported: false, status: "cancelled" } as const;
  const filters = { query: "Sam", status: "active", access: "all", home: "all", plan: "all", arrearsUserIds: new Set<string>() };
  assert.equal(matchesClubMemberDirectoryFilters(common, filters), true);
  assert.equal(matchesClubMemberDirectoryFilters(common, { ...filters, query: "" }), false);
});
