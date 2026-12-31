import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { selectPrimaryClubMembership } from "../lib/club-member-directory";

const read=(path:string)=>readFileSync(path,"utf8");

test("superseded contracts do not take primary position in John, Fraser, Keira, Darren or Ruben regression scenarios",()=>{
  const now=new Date("2026-12-21T12:00:00Z");
  const john=selectPrimaryClubMembership([
    {id:"john-old-standard",status:"active",startsAt:"2025-01-01T00:00:00Z",endsAt:"2026-11-01T00:00:00Z"},
    {id:"john-current-family",status:"active",startsAt:"2026-11-02T00:00:00Z",endsAt:"2027-01-03T00:00:00Z"},
  ],now);
  assert.equal(john?.id,"john-current-family");
  assert.equal(selectPrimaryClubMembership([{id:"fraser-current",status:"active",startsAt:"2026-12-01T00:00:00Z",endsAt:"2027-01-10T00:00:00Z"}],now)?.id,"fraser-current");
  assert.equal(selectPrimaryClubMembership([{id:"keira-expired",status:"expired",startsAt:"2025-01-01T00:00:00Z",endsAt:"2026-01-01T00:00:00Z"}],now),undefined);
  const shared={id:"moorhouse-shared",status:"active",startsAt:"2026-09-01T00:00:00Z",endsAt:"2027-01-01T00:00:00Z"};
  assert.equal(selectPrimaryClubMembership([shared],now)?.id,"moorhouse-shared");
  assert.equal(selectPrimaryClubMembership([shared],now)?.id,"moorhouse-shared");
});

test("Club exposes staff household creation, searchable household selection and role editing",()=>{
  const onboarding=read("components/club-member-onboarding.tsx");
  const household=read("components/club-membership-household.tsx");
  const actions=read("app/club/members/actions.ts");
  assert.match(onboarding,/createSharedMembershipAction/);
  assert.match(onboarding,/Find another covered member/);
  assert.match(onboarding,/Household classification|Classification/);
  assert.match(onboarding,/does not create an R12 billing arrangement, take payment, or change external collections/);
  assert.match(household,/Name, email or membership reference/);
  assert.match(household,/Save classification/);
  assert.match(actions,/club_create_staff_shared_membership/);
  assert.match(actions,/club_search_membership_conversion_candidates/);
  assert.match(actions,/club_convert_membership_to_shared_with_terms/);
  assert.match(actions,/club_convert_shared_membership_to_individual/);
  assert.match(onboarding,/Paid through/);
  assert.match(onboarding,/Billing frequency/);
  assert.match(onboarding,/Responsible payer/);
  assert.match(onboarding,/coverageRole/);
});

test("shared membership sales expose the payer profile as the next receipt-management step",()=>{
  const onboarding=read("components/club-member-onboarding.tsx");
  assert.match(onboarding,/setCreatedMembershipId\(result\.membershipId\)/);
  assert.match(onboarding,/Open payer profile and record receipt/);
  assert.match(onboarding,/Existing external collection arrangements were not created or changed/);
});

test("shared payer changes stay on covered people and refuse unresolved or differently owned collections",()=>{
  const household=read("components/club-membership-household.tsx");
  const actions=read("app/club/members/actions.ts");
  const migration=read("supabase/migrations/2027-04-57-madhouse-shared-payer-management.sql");
  const fixture=read("tests/sql/member-household-billing-lifecycle.sql");
  assert.match(household,/Make responsible payer/);
  assert.match(household,/Changing payer does not transfer a Stripe or GoCardless arrangement/);
  assert.match(actions,/club_change_shared_membership_responsible_payer/);
  assert.match(actions,/memberships\.manage[\s\S]*memberships\.assign/);
  assert.match(migration,/The new responsible payer must already be covered by this shared membership/);
  assert.match(migration,/o\.state in \('upcoming','due','payment_pending','failed','grace','retry_scheduled','overdue'\)/);
  assert.match(migration,/a\.customer_id is distinct from payer\.id/);
  assert.match(migration,/membership\.shared_payer_changed/);
  assert.doesNotMatch(migration,/update public\.club_membership_billing_arrangements/i);
  assert.match(fixture,/Verified household payer change did not update the shared contract only/);
  assert.match(fixture,/Payer changed while a payment period remained due/);
});

test("shared membership SQL records an idempotent contract without touching billing rows",()=>{
  const migration=read("supabase/migrations/2026-12-21-02-club-shared-membership-creation-and-conversion.sql");
  assert.match(migration,/club_create_staff_shared_membership/);
  assert.match(migration,/assignment_idempotency_key=key_value/);
  assert.match(migration,/club_membership_shared_contracts\(membership_id,organisation_id,arrangement_kind,responsible_payer_customer_id,paid_through_date,agreed_amount_minor/);
  assert.match(migration,/provider_arrangement_created',false/);
  assert.match(migration,/external_collection_changed',false/);
  assert.match(migration,/club_membership_billing_arrangements/);
  const createBody=migration.slice(migration.indexOf("create or replace function public.club_create_staff_shared_membership"),migration.indexOf("create or replace function public.club_convert_membership_to_shared_with_terms"));
  assert.doesNotMatch(createBody,/insert into public\.club_membership_billing_arrangements/i);
  assert.doesNotMatch(createBody,/insert into public\.club_membership_billing_obligations/i);
  assert.ok(createBody.indexOf("assignment_idempotency_key=key_value") < createBody.indexOf("A selected person already has overlapping membership coverage"),"retry lookup must precede duplicate-coverage rejection");
  assert.match(createBody,/count\(distinct coalesce\(c\.user_id,c\.id\)\)/);
  assert.match(createBody,/status='member'/);
  assert.match(createBody,/not in \('member','customer','guest'\)/);
  assert.match(createBody,/club_set_membership_household_member/);
  assert.doesNotMatch(createBody,/stripe|gocardless|subscription|payment_intent/i);
});

test("shared conversions preserve dates and provider arrangements and enforce household limits",()=>{
  const migration=read("supabase/migrations/2026-12-21-02-club-shared-membership-creation-and-conversion.sql");
  assert.match(migration,/Remove extra covered people before converting to Couples Membership/);
  assert.match(migration,/Remove additional covered people first/);
  assert.match(migration,/set starts_at=m\.starts_at,ends_at=m\.ends_at,status=m\.status/);
  assert.match(migration,/set starts_at=m\.starts_at,ends_at=m\.ends_at,status=old_status/);
  assert.match(migration,/provider_arrangement_changed',false/);
  assert.match(migration,/used membership benefits require individual review/i);
  assert.match(migration,/shared_to_individual/);
  assert.match(migration,/previous_shared_contract/);
  const registration=read("supabase/deployment/2026-12-21-02-club-shared-membership-creation-and-conversion-ledger-registration.sql");
  assert.match(registration,/supabase\/migrations\/2026-12-21-02-club-shared-membership-creation-and-conversion\.sql/);
  assert.match(registration,/94c48d792525248a8c9fc9fff249dc54779981f6d76d225c27fa96510e24c34e/);
  assert.match(registration,/checksum is distinct from v_checksum/);
  assert.match(registration,/has_function_privilege\('anon'/);
});
