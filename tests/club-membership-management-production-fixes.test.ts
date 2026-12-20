import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { clubDateInput, todayClubDateInput, membershipPaidThroughDateInput } from "../lib/club-date-display";

test("membership date inputs use the London calendar day, including BST timestamps", () => {
  assert.equal(clubDateInput("2026-07-13T23:00:00.000Z"), "2026-07-14");
  assert.equal(membershipPaidThroughDateInput("2026-07-14T23:00:00.000Z"), "2026-07-14");
  assert.match(todayClubDateInput(new Date("2026-07-13T23:30:00.000Z")), /^2026-07-14$/);
});

test("expired membership history renders the same guarded manager and household conversion workflow", () => {
  const profile = readFileSync("components/club-member-profile-layout.tsx", "utf8");
  const manager = readFileSync("components/club-membership-manager.tsx", "utf8");
  const migration = readFileSync("supabase/migrations/2026-12-20-club-membership-household-conversion.sql", "utf8");
  assert.match(profile, /profile\.memberships\.filter\(item => item\.id !== current\?\.id\)[\s\S]*<ClubMembershipManager/);
  assert.match(manager, /canManage && !providerManaged && detail\.status !== "cancelled"/);
  assert.match(manager, /onSubmit=\{event => \{ event\.preventDefault\(\); update\(new FormData\(event\.currentTarget\)\)/);
  assert.match(manager, /value=\{editDraft\.startsOn\}/);
  assert.match(manager, /value=\{editDraft\.reason\}/);
  assert.match(migration, /billing_arrangement_changed',false/);
  assert.match(migration, /amount_or_collection_changed',false/);
  assert.match(migration, /p_payer_customer_id/);
  assert.match(migration, /p_additional_customer_id/);
  assert.match(migration, /club_set_membership_household_member/);
  assert.match(migration, /club_entitlement_usage/);
  assert.match(migration, /Synthetic acceptance memberships cannot be converted/);
  assert.match(migration, /Synthetic acceptance accounts cannot be added/);
});

test("operational alert and payment history fixes keep imported and membership-linked records distinct", () => {
  const dashboard = readFileSync("supabase/migrations/2026-12-20-club-operational-alert-filtering.sql", "utf8");
  const history = readFileSync("supabase/migrations/2026-12-20-club-membership-provider-payment-history.sql", "utf8");
  const page = readFileSync("app/club/operational-alerts/page.tsx", "utf8");
  assert.match(dashboard, /imported\.imported_customer_id=c\.id/);
  assert.match(dashboard, /interval '30 days'/);
  assert.match(history, /'membership_id',t\.membership_id/);
  assert.match(page, /Open member profile/);
});

test("invitation queue reports safe RPC failure classes and provides status filters plus individual retries", () => {
  const action = readFileSync("app/club/members/activation/actions.ts", "utf8");
  const component = readFileSync("components/club-member-activation-invitations.tsx", "utf8");
  assert.match(action, /queue RPC failed/);
  assert.match(action, /PGRST202/);
  assert.match(component, /row\.state === "failed"/);
  assert.match(component, /Send \/ resend/);
  assert.match(component, /row\.state === "completed"/);
});

test("Member identity resolution permits only exact self lookup for ordinary members", () => {
  const migration = readFileSync("supabase/migrations/2026-12-20-club-member-self-identity-resolution-hotfix.sql", "utf8");
  assert.match(migration, /auth\.uid\(\) is distinct from p_user_id/);
  assert.match(migration, /club_has_active_role\(p_organisation_id,array\['gym_staff','gym_admin','owner'\]\)/);
  assert.match(migration, /where m\.organisation_id=p_organisation_id and m\.user_id=p_user_id and m\.active/);
  assert.match(migration, /from public,anon,authenticated/);
  assert.match(migration, /to authenticated/);
  assert.match(migration, /has_function_privilege\('anon'/);
});

test("consolidated migration registration is guarded, full-path, checksum-exact, and verifies all four effects first", () => {
  const registration = readFileSync("supabase/deployment/2026-12-20-club-membership-management-ledger-registration.sql", "utf8");
  for (const name of [
    "2026-12-20-club-operational-alert-filtering.sql",
    "2026-12-20-club-membership-provider-payment-history.sql",
    "2026-12-20-club-membership-household-conversion.sql",
    "2026-12-20-club-member-self-identity-resolution-hotfix.sql",
  ]) assert.match(registration, new RegExp(`supabase/migrations/${name.replaceAll(".", "\\.")}`));
  assert.match(registration, /checksum is distinct from item\.checksum/);
  assert.match(registration, /One or more of the four migration effects are not installed/);
  assert.match(registration, /Four-migration ledger postflight failed/);
  assert.match(registration, /on conflict\(migration_name\) do nothing/);
  assert.match(registration, /Authenticated workflow grants are missing/);
  assert.match(registration, /has_function_privilege\('authenticated'/);
});

test("household conversion displays configured Couples pricing and preserves collection records", () => {
  const ui = readFileSync("components/club-membership-conversion.tsx", "utf8");
  const migration = readFileSync("supabase/migrations/2026-12-20-club-membership-household-conversion.sql", "utf8");
  assert.match(ui, /priceLabel\(item\.priceMinor, item\.currency\)/);
  assert.match(ui, /current payer, billing arrangement and paid-through date/);
  assert.match(migration, /update public\.club_memberships set product_id=p\.id/);
  assert.match(migration, /billing_arrangement_changed',false/);
  assert.match(migration, /amount_or_collection_changed',false/);
  assert.doesNotMatch(migration, /insert into public\.club_membership_billing_arrangements/i);
  assert.doesNotMatch(migration, /insert into public\.club_membership_billing_obligations/i);
});
