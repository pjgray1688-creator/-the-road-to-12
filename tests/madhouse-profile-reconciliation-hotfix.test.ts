import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import test from "node:test";

const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8");
const migration = read("../supabase/migrations/2027-04-06-madhouse-production-reconciliation-profile-fixes.sql");
const profile = read("../components/club-member-profile-layout.tsx");
const staffNotes = read("../components/club-member-staff-notes.tsx");
const membership = read("../components/club-membership-manager.tsx");
const directory = read("../lib/club-member-directory.ts");
const webhook = read("../app/api/webhooks/gocardless/route.ts");

test("allocator patch rechecks imported identity after the import-row join and updates the matched ledger row", () => {
  assert.match(migration, /join public\.club_member_import_rows ir[\s\S]*ir\.imported_customer_id=p_customer_id[\s\S]*join public\.club_member_import_package_mappings/);
  assert.match(migration, /club_is_verified_imported_stripe_membership_payment\(tx\.id,p_membership_id,customer_row\.id/);
  assert.match(migration, /set membership_id=membership_row\.id,\s*customer_id=linked_customer,\s*reconciliation_state='matched'/);
  assert.match(migration, /club_madhouse_stripe_connect_application_bindings/);
});

test("expired memberships remain selectable for authorised management", () => {
  assert.match(directory, /selectMembershipForManagement[\s\S]*selectPrimaryClubMembership[\s\S]*\["active", "paused", "expired"\]/);
  assert.match(membership, /styles\.membershipActions/);
  assert.match(membership, /Record payment[\s\S]*Edit membership[\s\S]*Cancel membership/);
});

test("profile reads do not create emergency-view audit entries or synthetic account/payment notes", () => {
  const emergencyFunction = migration.slice(migration.indexOf("create or replace function public.club_get_member_emergency_contact"));
  assert.doesNotMatch(emergencyFunction.split("create or replace function public.club_get_member_profile_audit_activity")[0], /insert into public\.club_audit_events/);
  assert.match(migration, /e\.action<>'member\.emergency_contact_viewed'/);
  assert.doesNotMatch(profile, /new Date\(\)\.toISOString\(\), title: memberUserId \? "R12 account status/);
  assert.match(profile, /ClubMemberStaffNotes organisationId=\{organisationId\} customerId=\{customerId\} notes=\{staffNotes\} \/>/);
  assert.match(staffNotes, /Staff notes<\/h2>/);
});

test("GoCardless joining reference lookup is organisation and webhook-account scoped", () => {
  assert.doesNotMatch(webhook, /club_find_join_request_by_provider_reference/);
  const lookup = webhook.slice(webhook.indexOf('stage = "join_request_reference_lookup"'), webhook.indexOf('stage = "join_request_event_record"'));
  assert.match(lookup, /club_lookup_gocardless_join_request/);
  assert.match(lookup, /p_organisation_id: MADHOUSE_ORGANISATION_ID/);
  assert.match(lookup, /p_account_key: account/);
  assert.match(lookup, /p_provider_reference: parsed\.reference/);
  assert.match(lookup, /if \(lookupError\) throw lookupError/);
});
