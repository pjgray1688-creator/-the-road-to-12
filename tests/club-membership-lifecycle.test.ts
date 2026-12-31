import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const migration = readFileSync("supabase/migrations/2026-09-12-club-membership-lifecycle.sql", "utf8");

test("guest membership migration supports customer holders and safe same-org keys", () => {
  assert.match(migration, /customer_id uuid/);
  assert.match(migration, /membership_id, organisation_id/);
  assert.match(migration, /assignment_idempotency_key/);
  assert.match(migration, /club_assign_membership/);
  assert.match(migration, /club_end_membership/);
});

test("holder primary key is replaced before user_id becomes nullable", () => {
  const drop = migration.indexOf("drop constraint if exists club_membership_holders_pkey");
  const nullable = migration.indexOf("alter column user_id drop not null");
  const newPrimary = migration.indexOf("add constraint club_membership_holders_pkey primary key (id)");
  assert.ok(drop >= 0 && drop < nullable);
  assert.ok(nullable < newPrimary);
});

test("membership lifecycle RPCs are protected and linking materialises grants", () => {
  assert.match(migration, /revoke all on function public\.club_assign_membership[^;]+from public,anon/i);
  assert.match(migration, /grant execute on function public\.club_assign_membership[^;]+to authenticated/i);
  assert.match(migration, /club_link_customer_user/);
  assert.match(migration, /club_entitlement_grants/);
  assert.match(migration, /end_requested_at/);
  assert.match(migration, /p_customer_id is not null and v_customer\.user_id is null then insert/);
  assert.match(migration, /v_customer\.user_id is not null/);
  assert.match(migration, /already contains that user|existing\.user_id=p_user_id/);
  assert.match(migration, /p_customer_id is not null and v_customer\.user_id is null/);
});

test("couples membership keeps one membership with multiple user holders", () => {
  const source = readFileSync("lib/club-repository.ts", "utf8");
  assert.match(source, /holderUserIds\.flatMap/);
  assert.match(migration, /unnest\(v_users\)/);
});

test("onboarding does not require an account before recording membership", () => {
  const source = readFileSync("components/club-member-onboarding.tsx", "utf8");
  assert.match(source, /mode === "new"/);
  assert.match(source, /mode === "existing"/);
  assert.match(source, /Paid memberships activate only after the separate authorised payment workflow confirms receipt/);
});

test("membership administration exposes linking and fixed-term handling", () => {
  const actions = readFileSync("app/club/members/actions.ts", "utf8");
  const assignment = readFileSync("components/club-membership-assignment.tsx", "utf8");
  assert.match(actions, /linkClubCustomerAction/);
  assert.match(actions, /product\.durationDays/);
  assert.match(assignment, /Fixed term/);
  assert.match(assignment, /product\.billing/);
  assert.match(assignment, /Renewal dates remain separate from actual payment receipt/);
});

test("operations directory and customer profile support unlinked people", () => {
  const directory = readFileSync("components/club-members-directory.tsx", "utf8");
  const page = readFileSync("app/club/members/customer/[customerId]/page.tsx", "utf8");
  const profile = readFileSync("components/club-member-profile-layout.tsx", "utf8");
  assert.match(directory, /membershipName/);
  assert.match(directory, /row.imported \|\| !row.userId/);
  assert.match(directory, /`\/club\/members\/customer\/\$\{encodeURIComponent\(row.id\)\}`/);
  assert.match(page, /ClubMemberProfileLayout/);
  assert.match(profile, /<ClubMemberOnboarding[\s\S]*initialCustomerId=\{customerId\}[\s\S]*profileMode/);
});
