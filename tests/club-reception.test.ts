import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

test("reception composes the unified people search with authoritative workflows", () => {
  const source = readFileSync("components/club-reception.tsx", "utf8");
  assert.match(source, /ClubMemberOnboarding/);
  assert.match(source, /club\/members\/customer/);
  assert.match(source, /club\/members\//);
  assert.match(source, /Digital access awaits account link/);
  assert.match(source, /Declared cash is not confirmed payment/);
  assert.doesNotMatch(source, /Rotherham|Carlton|Golden Ticket/);
});

test("legacy reception route forwards staff to the protected access route and preserves organisation context", () => {
  const route = readFileSync("app/club/reception/page.tsx", "utf8");
  assert.match(route, /redirect\(`\/club\/access/);
  assert.match(route, /params\?\.org/);
  assert.match(route, /params\?\.location/);
  assert.match(route, /query\.set\("org"/);
  assert.match(route, /query\.set\("location"/);
});

test("customer creation and account linking use the audit boundary", () => {
  const source = readFileSync("app/club/members/actions.ts", "utf8");
  const migration = readFileSync("supabase/migrations/2026-11-18-member-acquisition-onboarding.sql", "utf8");
  assert.match(source, /action: "person\.created"/);
  assert.match(source, /club_staff_link_member_account/);
  assert.match(migration, /'member\.account_staff_linked'/);
  assert.match(migration, /auth\.uid\(\),actor_role/);
});
