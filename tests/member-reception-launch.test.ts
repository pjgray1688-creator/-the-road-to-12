import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { requiresMadhouseProviderCheckout } from "../lib/madhouse-billing";

const read = (path: string) => readFileSync(path, "utf8");
const migration = read("supabase/migrations/2026-11-30-member-reception-launch-safety.sql");
const actions = read("app/club/members/actions.ts");
const onboarding = read("components/club-member-onboarding.tsx");
const assignment = read("components/club-membership-assignment.tsx");
const profile = read("app/club/members/[userId]/page.tsx");

test("paid Madhouse products cannot bypass trusted checkout through staff assignment", () => {
  assert.equal(requiresMadhouseProviderCheckout("madhouse-gym", { priceMinor: 2700, sellable: true }), true);
  assert.equal(requiresMadhouseProviderCheckout("madhouse-gym", { priceMinor: 0, sellable: true }), false);
  assert.equal(requiresMadhouseProviderCheckout("madhouse-gym", { priceMinor: 2700, sellable: false }), false);
  assert.equal(requiresMadhouseProviderCheckout("another-club", { priceMinor: 2700, sellable: true }), false);
  assert.match(actions, /requiresMadhouseProviderCheckout\(context\.organisation\.slug, product\)/);
  assert.doesNotMatch(actions, /item\.kind === "membership" && item\.sellable/);
  assert.match(migration, /new\.source='staff_assignment'/);
  assert.match(migration, /o\.slug='madhouse-gym' and p\.sellable and p\.price_minor>0/);
  assert.match(migration, /Paid Madhouse memberships require trusted checkout confirmation/);
});

test("reception can create a person without activating a paid membership", () => {
  assert.match(onboarding, /disabled=\{pending \|\| !canAssign \|\| mode === "existing" && !existingId\}/);
  assert.match(onboarding, /No membership yet/);
  assert.match(onboarding, /Add member record/);
  assert.match(onboarding, /Open member record/);
  assert.match(onboarding, /Person added\. Choose a membership when payment details are ready/);
  assert.match(onboarding, /createClubCustomerAction/);
});

test("member profiles open the existing sale flow against the current customer without offering duplicate-person creation", () => {
  const profileLayout = read("components/club-member-profile-layout.tsx");
  const customerProfile = read("app/club/members/customer/[customerId]/page.tsx");
  assert.match(profileLayout, /canAssignMemberships && !hasExpiredActiveMembership \? <Surface[\s\S]*ClubMemberOnboarding/);
  assert.match(profileLayout, /href="#member-profile-sale">Add membership or pass/);
  assert.match(profileLayout, /Surface id="member-profile-sale"/);
  assert.match(profileLayout, /initialCustomerId=\{customerId\} profileMode/);
  assert.match(onboarding, /Add a membership or pass/);
  assert.match(onboarding, /useState\(profileMode\)/);
  assert.match(onboarding, /useState<"new" \| "existing">\(initialCustomerId \? "existing" : "new"\)/);
  assert.match(onboarding, /if \(!customerId\) \{ const created = await createClubCustomerAction/);
  assert.match(onboarding, /createSharedMembershipAction/);
  assert.match(onboarding, /Register another covered member/);
  assert.match(onboarding, /createClubCustomerAction\(\{ organisationId, displayName, email: newHolderEmail\.trim\(\) \|\| undefined/);
  assert.match(onboarding, /It has no membership or access until you finish and save the shared contract/);
  assert.match(customerProfile, /canAssignMemberships=\{canManageHousehold\}/);
});

test("staff counter-sale confirmation links to both payment review and the member profile", () => {
  const onboarding = readFileSync("components/club-member-onboarding.tsx", "utf8");
  assert.match(onboarding, /setCreatedCustomerId\(customerId\)/);
  assert.match(onboarding, /Open payment review/);
  assert.match(onboarding, /Open member record/);
  assert.match(onboarding, /Payment recorded for review/);
});

test("Madhouse front desk can record an audited Golden Ticket receipt from the membership form", () => {
  assert.match(onboarding, /organisationSlug === "madhouse-gym" && product\.kind === "membership" && product\.isLifetime && product\.priceMinor > 0/);
  assert.match(onboarding, /recordMadhouseGoldenTicketCounterSaleAction/);
  assert.match(onboarding, /Check the receipt or successful terminal screen before confirming/);
  assert.match(onboarding, /No recurring collection was created/);
  assert.match(onboarding, /Lifetime membership · no expiry/);
  assert.match(actions, /club_record_madhouse_golden_ticket_counter_sale/);
});

test("membership assignment retries use one client-generated idempotency key", () => {
  assert.match(assignment, /useState\(\(\) => crypto\.randomUUID\(\)\)/);
  assert.match(assignment, /idempotencyKey/);
  assert.match(assignment, /setIdempotencyKey\(crypto\.randomUUID\(\)\)/);
});

test("customer creation serialises normalised email checks at the database boundary", () => {
  assert.match(migration, /pg_advisory_xact_lock/);
  assert.match(migration, /lower\(btrim\(email\)\)=v_email/);
  assert.match(migration, /errcode='23505'/);
  assert.match(actions, /error\.code === "INVALID"/);
});

test("linked member profile exposes authorised checkout and recurring billing state", () => {
  assert.match(migration, /club_get_member_join_state/);
  assert.match(migration, /club_capability_allowed\(p_organisation_id,auth\.uid\(\),'payments\.take'\)/);
  assert.match(migration, /revoke all on function public\.club_get_member_join_state\(uuid,uuid\) from public,anon,authenticated/);
  assert.match(profile, /club_get_member_join_state/);
  assert.match(profile, /club_list_customer_billing/);
  const profileLayout = read("components/club-member-profile-layout.tsx");
  assert.match(profile, /club_get_member_join_state/);
  assert.match(profileLayout, /Initial payment/);
  assert.match(profileLayout, /Recurring payment authority/);
  assert.match(profileLayout, /Stripe · Franchise/);
});

test("launch migration is included in the reviewed deployment manifest", () => {
  assert.match(read("supabase/deployment/2026-11-22-madhouse-launch-migrations.txt"), /2026-11-30-member-reception-launch-safety\.sql/);
});
