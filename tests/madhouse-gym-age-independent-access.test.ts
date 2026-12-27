import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const migration = readFileSync("supabase/migrations/2027-04-15-madhouse-gym-age-independent-access.sql", "utf8");
const glowAge = readFileSync("supabase/migrations/2027-01-23-glow-customer-details-and-age-safety.sql", "utf8");
const profile = readFileSync("components/club-member-profile-layout.tsx", "utf8");
const consolePage = readFileSync("components/club-access-console.tsx", "utf8");
const accessPage = readFileSync("app/club/access/page.tsx", "utf8");

test("Madhouse door age checks are scoped out while the shared non-Madhouse rule remains", () => {
  assert.match(migration, /definition := replace\(definition, door_gate,[\s\S]+?if is_door_controlled and p_organisation_id <>/);
  assert.match(migration, /definition := replace\(definition, eligible_gate,[\s\S]+?p_organisation_id =/);
  assert.match(migration, /Expected one unchanged door age gate/);
  assert.match(migration, /Expected one unchanged 24-hour adult gate/);
  assert.match(glowAge, /Glow Zone sunbeds are available only to customers aged 18 or over/);
  assert.match(glowAge, /club_glow_effective_age_status/);
  assert.match(profile, /organisationSlug === "glow-zone"[\s\S]*?accessAge/);
  assert.match(consolePage, /showAgeEligibility && decision\.ageState/);
  assert.match(accessPage, /showAgeEligibility=\{context\.organisation\.slug !== "madhouse-gym"\}/);
});
