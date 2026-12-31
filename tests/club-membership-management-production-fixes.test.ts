import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { clubDateInput, todayClubDateInput, membershipEndBoundaryFromPaidThroughDate, membershipPaidThroughDateInput } from "../lib/club-date-display";

test("membership date inputs use the London calendar day, including BST timestamps", () => {
  assert.equal(clubDateInput("2026-07-13T23:00:00.000Z"), "2026-07-14");
  assert.equal(membershipPaidThroughDateInput("2026-07-14T23:00:00.000Z"), "2026-07-14");
  assert.match(todayClubDateInput(new Date("2026-07-13T23:30:00.000Z")), /^2026-07-14$/);
  assert.equal(membershipEndBoundaryFromPaidThroughDate("2026-03-28"), "2026-03-29T00:00:00.000Z");
  assert.equal(membershipEndBoundaryFromPaidThroughDate("2026-10-24"), "2026-10-24T23:00:00.000Z");
});

test("membership editing saves dates for provider-managed imported records without writing nonexistent columns or changing collection data", () => {
  const migration = readFileSync("supabase/migrations/2026-12-21-01-club-membership-edit-and-family-setup.sql", "utf8");
  const updateBody = migration.match(/create or replace function public\.club_update_manual_membership[\s\S]*?\n\$\$;/)?.[0] ?? "";
  const expiryTrigger = migration.match(/create or replace function public\.club_set_fixed_term_membership_boundary[\s\S]*?\n\$\$;/)?.[0] ?? "";
  const manager = readFileSync("components/club-membership-manager.tsx", "utf8");
  const profileCss = readFileSync("components/club-member-profile-layout.module.css", "utf8");
  assert.ok(updateBody, "the installed membership edit RPC is replaced in the forward migration");
  assert.match(updateBody, /update public\.club_memberships set product_id=p\.id,status=p_status,starts_at=.*?,ends_at=new_ends\s+where/);
  assert.doesNotMatch(updateBody, /club_memberships set[^;]*updated_at/i);
  assert.match(expiryTrigger, /R12_EXPLICIT_LEGACY_EXPIRY_UPDATE_V1/);
  assert.match(updateBody, /billing_records_preserved',had_billing/);
  assert.match(updateBody, /update public\.club_membership_shared_contracts set paid_through_date=/);
  assert.doesNotMatch(updateBody, /update public\.club_membership_billing_arrangements|delete from public\.club_membership_billing_arrangements|insert into public\.club_membership_billing_arrangements/i);
  assert.match(manager, /You can correct membership validity here\. This does not change the existing provider/);
  assert.doesNotMatch(manager, /if \(providerManaged\) \{ setMessage\("Provider-managed membership terms can only be changed/);
  assert.match(manager, /disabled=\{pending\} type="submit">\{pending \? "Saving…" : "Save membership"\}/);
  assert.match(profileCss, /\.history article > section\s*\{[\s\S]*grid-column:\s*1 \/ -1/);
});

test("authorised Family terms are available inside the normal membership profile controls", () => {
  const manager = readFileSync("components/club-membership-manager.tsx", "utf8");
  const layout = readFileSync("components/club-member-profile-layout.tsx", "utf8");
  const memberPage = readFileSync("app/club/members/[userId]/page.tsx", "utf8");
  const customerPage = readFileSync("app/club/members/customer/[customerId]/page.tsx", "utf8");
  assert.match(manager, /detail\.shared_contract && configuredProduct\?\.name\.toLowerCase\(\)\.includes\("family"\) && canManageFamilyPricing/);
  assert.match(manager, /<ClubFamilyContractTerms organisationId=\{organisationId\} membershipId=\{detail\.id\}/);
  assert.match(layout, /familyContracts\[currentDetail\.id\]/);
  assert.match(memberPage, /detail\.shared_contract/);
  assert.match(customerPage, /detail\.shared_contract/);
  assert.match(memberPage, /selectMembershipForManagement\(profile\.memberships\)/);
  assert.match(customerPage, /selectMembershipForManagement\(memberships\)/);
});

test("expired membership history renders the same guarded manager and household conversion workflow", () => {
  const profile = readFileSync("components/club-member-profile-layout.tsx", "utf8");
  const manager = readFileSync("components/club-membership-manager.tsx", "utf8");
  const migration = readFileSync("supabase/migrations/2026-12-20-club-membership-household-conversion.sql", "utf8");
  assert.match(profile, /profile\.memberships\.filter\(item => item\.id !== current\?\.id\)[\s\S]*<ClubMembershipManager/);
  assert.match(manager, /canManage && detail\.status !== "cancelled"/);
  assert.match(manager, /HouseholdPersonPicker/);
  assert.match(manager, /membershipSummary/);
  assert.match(manager, /providerPaymentSucceeded/);
  assert.match(manager, /Responsible payer/);
  assert.match(manager, /scheduleStripeMembershipCancellationAction/);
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
  const ui = readFileSync("components/club-membership-manager.tsx", "utf8");
  const migration = readFileSync("supabase/migrations/2026-12-20-club-membership-household-conversion.sql", "utf8");
  assert.match(ui, /as payer and add/);
  assert.match(ui, /Household payment/);
  assert.match(migration, /update public\.club_memberships set product_id=p\.id/);
  assert.match(migration, /billing_arrangement_changed',false/);
  assert.match(migration, /amount_or_collection_changed',false/);
  assert.doesNotMatch(migration, /insert into public\.club_membership_billing_arrangements/i);
  assert.doesNotMatch(migration, /insert into public\.club_membership_billing_obligations/i);
});

test("household picker and payment setup preserve tenant and provider boundaries", () => {
  const migration = readFileSync("supabase/migrations/2026-12-21-club-membership-household-management-search-role.sql", "utf8");
  const action = readFileSync("app/club/members/stripe-payments/actions.ts", "utf8");
  const memberUi = readFileSync("components/member-stripe-payment-method.tsx", "utf8");
  const memberProfile = readFileSync("app/member-hub/profile/page.tsx", "utf8");
  const profile = readFileSync("components/club-member-profile-layout.tsx", "utf8");
  assert.match(migration, /club_capability_allowed\(p_organisation_id,auth\.uid\(\),'memberships\.assign'\)/);
  assert.match(migration, /to_jsonb\(c\)->>'acceptance_test'/);
  assert.match(migration, /action in \('added','removed','role_updated'\)/);
  assert.match(migration, /holder_customer\.user_id=auth\.uid\(\)/);
  assert.match(migration, /Synthetic acceptance members cannot create provider payment sessions/);
  assert.match(migration, /to_jsonb\(m\)->>'acceptance_test'/);
  assert.match(migration, /linked account is not an active member of this organisation/);
  assert.match(migration, /club_entitlement_grants set ends_at=least\(coalesce\(ends_at,now\(\)\),now\(\)\)/);
  assert.match(migration, /create or replace function public\.club_list_my_madhouse_stripe_flows/);
  assert.match(migration, /f\.customer_id=v_customer_id and f\.action_kind='card_setup'/);
  assert.doesNotMatch(migration.match(/create or replace function public\.club_list_my_madhouse_stripe_flows[\s\S]*?end \$\$;/)?.[0] ?? "", /checkout_url|stripe_payment_method_id/);
  assert.match(action, /memberOrManager\(input\)/);
  assert.match(memberUi, /This step does not take a payment or change your paid-through date/);
  assert.match(action, /SetupIntent only stores a consented payment method/);
  assert.match(action, /does not create a/);
  assert.match(action, /subscription or collect the first payment/);
  assert.match(memberUi, /Card securely authorised; not yet used for collections/);
  assert.match(memberProfile, /club_list_my_madhouse_stripe_flows/);
  assert.match(action, /memberReturn \? `\$\{origin\}\/member-hub\/profile\?payment_setup=complete`/);
  assert.doesNotMatch(profile, /All current and future locations/);
  assert.match(profile, /Customer-matched GoCardless payments · membership allocation not recorded/);
});

test("membership cancellation cannot extend paid coverage and reports external collection ownership", () => {
  const action = readFileSync("app/club/members/stripe-payments/actions.ts", "utf8");
  const manager = readFileSync("components/club-membership-manager.tsx", "utf8");
  const provider = readFileSync("lib/stripe-join-provider.ts", "utf8");
  const migration = readFileSync("supabase/migrations/2026-12-21-club-membership-household-management-search-role.sql", "utf8");
  assert.match(action, /effective > Date\.parse\(detail\.ends_at\)/);
  assert.match(action, /memberships\.assign/);
  assert.match(action, /membershipPaidThroughDateInput\(input\.effectiveAt\) !== todayClubDateInput\(\)/);
  assert.match(action, /club_record_madhouse_stripe_cancellation/);
  assert.match(action, /club_get_scheduled_madhouse_stripe_cancellation/);
  assert.match(action, /club_reverse_madhouse_stripe_cancellation/);
  assert.match(provider, /reverseExistingMemberStripeSubscriptionCancellation[\s\S]*cancel_at: ""/);
  assert.match(migration, /previous_ends_at/);
  assert.match(migration, /The cancellation is due, already changed, or no longer matches/);
  assert.match(migration, /club_get_scheduled_madhouse_stripe_cancellation/);
  assert.match(migration, /club_reverse_madhouse_stripe_cancellation/);
  assert.match(migration, /previous_ends_at/);
  assert.match(manager, /Reverse scheduled cancellation/);
  assert.match(manager, /max=\{detail\.ends_at \? membershipPaidThroughDateInput\(detail\.ends_at\) : undefined\}/);
  assert.match(manager, /Club Manager still controls this collection/);
  assert.match(manager, /GoCardless can only cancel this mandate immediately/);
});

test("scheduled Stripe cancellation is visible only for an exact live request and reversal restores the saved expiry", () => {
  const migration = readFileSync("supabase/migrations/2026-12-21-club-membership-household-management-search-role.sql", "utf8");
  const statusBody = migration.match(/create or replace function public\.club_get_scheduled_madhouse_stripe_cancellation[\s\S]*?end \$\$;/)?.[0] ?? "";
  const reversalBody = migration.match(/create or replace function public\.club_reverse_madhouse_stripe_cancellation[\s\S]*?end \$\$;/)?.[0] ?? "";
  assert.match(statusBody, /metadata->>'provider_confirmed'='true'/);
  assert.match(statusBody, /effective_at<=now\(\)/);
  assert.match(statusBody, /m\.ends_at is distinct from effective_at/);
  assert.match(statusBody, /club_capability_allowed\(p_organisation_id,auth\.uid\(\),'memberships\.manage'\)/);
  assert.doesNotMatch(statusBody, /for update|for share/i);
  assert.match(reversalBody, /club_capability_allowed\(p_organisation_id,auth\.uid\(\),'memberships\.assign'\)/);
  assert.match(reversalBody, /ends_at=original_ends_at/);
  assert.match(reversalBody, /provider_cancellation_cleared',true/);
});

test("household management forward ledger checksum matches the exact SQL source", () => {
  const sql = readFileSync("supabase/migrations/2026-12-21-club-membership-household-management-search-role.sql");
  const registration = readFileSync("supabase/deployment/2026-12-21-club-membership-household-management-ledger-registration.sql", "utf8");
  assert.match(registration, new RegExp(createHash("sha256").update(sql).digest("hex")));
});

test("Stripe arrangement binding is derived only from exact canonical membership, payer, and subscription evidence", () => {
  const migration = readFileSync("supabase/migrations/2026-12-21-00-madhouse-stripe-arrangement-binding-compat.sql", "utf8");
  const registration = readFileSync("supabase/deployment/2026-12-21-00-madhouse-stripe-arrangement-binding-ledger-registration.sql", "utf8");
  assert.match(migration, /r\.stripe_subscription_id as subscription_id/);
  assert.match(migration, /f\.stripe_subscription_id/);
  assert.match(migration, /b\.customer_id=a\.customer_id and b\.subscription_id=a\.provider_subscription_reference/);
  assert.match(migration, /lower\(org\.slug\)='madhouse-gym'/);
  assert.match(migration, /b\.stripe_merchant_entity is distinct from 'madhouse_franchise'/);
  assert.match(migration, /Conflicting canonical Stripe account evidence/);
  assert.match(migration, /a\.stripe_account_id is null and a\.stripe_merchant_entity is null/);
  assert.doesNotMatch(migration, /set\s+(?:collection_control|provider_authority_state|provider_subscription_reference)\s*=/i);
  assert.match(registration, /supabase\/migrations\/2026-12-21-00-madhouse-stripe-arrangement-binding-compat\.sql/);
  assert.match(registration, new RegExp(createHash("sha256").update(readFileSync("supabase/migrations/2026-12-21-00-madhouse-stripe-arrangement-binding-compat.sql")).digest("hex")));
});
