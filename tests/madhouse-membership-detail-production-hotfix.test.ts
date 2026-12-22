import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const migration = readFileSync("supabase/migrations/2027-04-03-madhouse-membership-management-installed-schema-hotfix.sql", "utf8");
const memberProfile = readFileSync("app/club/members/[userId]/page.tsx", "utf8");
const customerProfile = readFileSync("app/club/members/customer/[customerId]/page.tsx", "utf8");
const postgresFixture = readFileSync("tests/sql/member-household-billing-lifecycle.sql", "utf8");

test("membership detail RPC reads optional payment metadata through row JSON", () => {
  for (const field of ["receipt_date", "billing_period_start", "billing_period_end", "paid_through_date", "recorded_by", "verification_note"]) {
    assert.match(migration, new RegExp(`to_jsonb\\(pay\\)->>'${field}'`));
    assert.doesNotMatch(migration, new RegExp(`pay\\.${field}\\b`));
  }
  assert.match(migration, /o\.coverage_start_at/);
  assert.match(migration, /o\.coverage_end_at/);
});

test("both member profile routes request household details only for shared contracts", () => {
  assert.match(memberProfile, /currentDetailIsShared/);
  assert.match(memberProfile, /current && currentDetailIsShared \? supabase\.rpc\("club_get_membership_household"/);
  assert.match(customerProfile, /currentMembershipIsShared/);
  assert.match(customerProfile, /current && currentMembershipIsShared\s*\? await supabase\.rpc\("club_get_membership_household"/);
});

test("PostgreSQL regression fixture executes the RPC after removing optional payment columns", () => {
  assert.match(postgresFixture, /drop column if exists receipt_date/);
  assert.match(postgresFixture, /drop column if exists verification_note/);
  assert.match(postgresFixture, /public\.club_get_membership_management_detail\(/);
  assert.match(postgresFixture, /did not fall back to obligation coverage boundaries/);
});
