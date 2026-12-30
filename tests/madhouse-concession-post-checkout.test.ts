import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const join = readFileSync("components/madhouse-public-join.tsx", "utf8");
const catalogue = readFileSync("lib/madhouse-catalogue.ts", "utf8");
const profile = readFileSync("components/club-member-profile-layout.tsx", "utf8");
const productionSql = readFileSync("supabase/deployment/2027-01-24-production-catalogue-compatibility.sql", "utf8");
const readinessSql = readFileSync("supabase/migrations/2027-04-48-madhouse-concession-post-join-verification-and-owner-access.sql", "utf8");

test("Madhouse concession joining uses the normal online Continue flow and explains in-gym verification", () => {
  assert.doesNotMatch(join, /concessionReview/);
  assert.doesNotMatch(join, /mailto:members@r12\.live\?subject=Concession/);
  assert.match(join, /Continue with \{product\?\.name/);
  assert.match(join, /Concession eligibility is checked by Madhouse staff in the gym after joining/);
  assert.match(catalogue, /concession eligibility is checked by Madhouse staff in the gym after joining/);
  assert.match(catalogue, /"Concession Monthly": \{[^\n]*eligibilityVerificationRequired: true/);
});

test("authorised membership managers can verify a new concession member after activation", () => {
  assert.match(profile, /joinState\.product_name === "Concession Monthly" && organisationSlug === "madhouse-gym" && canManageMemberships/);
  assert.match(profile, /<ClubMembershipEligibility organisationId=\{organisationId\} joinRequestId=\{joinState\.id\}/);
  assert.match(readinessSql, /club_list_madhouse_pending_concession_verifications/);
  assert.match(readinessSql, /r\.status not in \('active','completed'\)/);
  assert.match(readinessSql, /rule\.catalogue_code='madhouse\.membership\.discount\.v1'/);
});

test("production SQL preserves concession post-join verification with explicit rejection and cross-organisation safeguards", () => {
  assert.match(productionSql, /r\.status in \('active','completed'\) and r\.upfront_payment_state='confirmed'/);
  assert.match(productionSql, /p\.name='Concession Monthly'/);
  assert.match(productionSql, /p_organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid/);
  assert.match(productionSql, /v\.status='rejected'/);
  assert.match(productionSql, /and not exists\(select 1 from public\.club_membership_eligibility_verifications v[\s\S]*v\.status='approved'/);
});
