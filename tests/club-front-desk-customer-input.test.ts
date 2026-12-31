import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { normalizeStaffCustomerInput } from "../lib/club-customer-input";

test("front desk can create a named gym customer without email or smartphone details", () => {
  assert.deepEqual(normalizeStaffCustomerInput({ displayName: "  Pat Member  " }), {
    ok: true,
    displayName: "Pat Member",
  });
});

test("optional email is normalized and still validated when supplied", () => {
  assert.deepEqual(normalizeStaffCustomerInput({ displayName: "Pat Member", email: " PAT@EXAMPLE.TEST ", phone: " 07700 900000 " }), {
    ok: true,
    displayName: "Pat Member",
    email: "pat@example.test",
    phone: "07700 900000",
  });
  assert.equal(normalizeStaffCustomerInput({ displayName: "Pat Member", email: "not-an-email" }).ok, false);
  assert.equal(normalizeStaffCustomerInput({ displayName: " ", email: "" }).ok, false);
});

test("staff creation uses optional email while account invitations stay a separate workflow", () => {
  const action = readFileSync("app/club/members/actions.ts", "utf8");
  const onboarding = readFileSync("components/club-member-onboarding.tsx", "utf8");
  const assignment = readFileSync("components/club-membership-assignment.tsx", "utf8");
  const schema = readFileSync("supabase/migrations/2026-09-07-club-classes-bookings-services.sql", "utf8");
  assert.match(action, /normalizeStaffCustomerInput\(input\)/);
  assert.match(action, /details\.email \? \{ email: details\.email \} : \{\}/);
  assert.match(onboarding, /Email <span className="muted">\(optional\)<\/span>/);
  assert.match(schema, /display_name text not null[\s\S]*?email text,/);
  assert.match(onboarding, /permanent door PIN/);
  assert.match(onboarding, /Open payment review/);
  assert.match(assignment, /Open payment review/);
});
