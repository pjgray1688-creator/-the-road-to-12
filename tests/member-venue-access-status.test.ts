import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { memberAccessCredentialState } from "../lib/member-access-credential-state";

const migration = readFileSync("supabase/migrations/2027-03-22-member-venue-access-status.sql", "utf8");
const venueUi = readFileSync("components/member-access-venue-eligibility.tsx", "utf8");

test("an eligible member can see a valid QR even when the returned PIN is not six digits", () => {
  assert.deepEqual(memberAccessCredentialState({ accessAllowed: true, pin: "12345678", qrToken: `R12-${"A".repeat(32)}` }), {
    pinAvailable: false, qrAvailable: true, anyAvailable: true,
  });
});

test("inactive membership hides otherwise valid credentials", () => {
  assert.deepEqual(memberAccessCredentialState({ accessAllowed: false, pin: "123456", qrToken: `R12-${"B".repeat(32)}` }), {
    pinAvailable: false, qrAvailable: false, anyAvailable: false,
  });
});

test("venue access status is tenant-scoped and returns membership eligibility separately from door state", () => {
  assert.match(migration, /security definer set search_path=pg_catalog,public/);
  assert.match(migration, /m\.organisation_id=p_organisation_id and m\.user_id=auth\.uid\(\) and m\.active/);
  assert.match(migration, /club_check_member_location_access\(\s*p_organisation_id,auth\.uid\(\),l\.id,now\(\)/);
  assert.match(migration, /'membershipEligible'/);
  assert.match(migration, /'doorAccessMode',l\.access_mode/);
  assert.match(migration, /'doorAccessState',case[\s\S]*?when l\.access_mode='DISABLED'[\s\S]*?when l\.access_mode='CHECKIN_ONLY'[\s\S]*?club_access_devices/);
  assert.match(migration, /revoke all on function public\.club_get_my_venue_access_status\(uuid\) from public,anon,authenticated/);
  assert.match(migration, /grant execute on function public\.club_get_my_venue_access_status\(uuid\) to authenticated/);
  assert.doesNotMatch(migration, /\b(insert into|update public\.|delete from)\b/i);
});

test("venue UI shows only restricted-entry locations with a reason and next step", () => {
  assert.match(venueUi, /club_get_my_venue_access_status/);
  assert.match(venueUi, /if \(!restricted\.length\) return null/);
  assert.match(venueUi, /Your current membership does not include this venue/);
  assert.match(venueUi, /What to do:/);
  assert.doesNotMatch(venueUi, /Membership eligibility does not activate a venue’s door system/);
  assert.match(venueUi, /club_get_my_venue_access_status/);
});
