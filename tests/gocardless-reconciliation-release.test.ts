import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const grants = readFileSync("supabase/migrations/2027-02-26-gocardless-member-choice-read-privileges.sql", "utf8");
const settlement = readFileSync("supabase/migrations/2027-02-27-gocardless-paid-out-settlement-semantics.sql", "utf8");
const action = readFileSync("app/club/payments/gocardless-reconciliation/actions.ts", "utf8");
const ui = readFileSync("components/gocardless-reconciliation-panel.tsx", "utf8");
const referenceMigration = readFileSync("supabase/migrations/2027-03-01-gocardless-import-reference-normalization.sql", "utf8");
const identityMigration = readFileSync("supabase/migrations/2027-03-02-gocardless-provider-customer-identity-links.sql", "utf8");
const duplicateIdentityMigration = readFileSync("supabase/migrations/2027-03-05-provider-customer-identity-duplicates.sql", "utf8");

test("membership-choice migration records only the four verified service-role SELECT grants", () => {
  for (const table of ["club_customers", "club_membership_holders", "club_memberships", "club_products"]) {
    assert.match(grants, new RegExp(`public\\.${table}`));
  }
  assert.match(grants, /grant select on table[\s\S]*to service_role/);
  assert.doesNotMatch(grants, /grant\s+(?:all|insert|update|delete)|disable row level security/i);
  assert.doesNotMatch(grants, /to\s+(?:anon|authenticated)/i);
});

test("GoCardless account summaries group payments by provider customer and show source reference conflicts", () => {
  assert.match(action, /groupGoCardlessProviderRecords/);
  assert.match(action, /normalizeGoCardlessImportSourceRow/);
  assert.match(readFileSync("lib/gocardless-account-reconciliation.ts", "utf8"), /membershipName: typeof normalized\.membershipName/);
  assert.match(ui, /Provider customers and payment history/);
  assert.match(ui, /conflicting imported customer or legacy references/);
  assert.match(ui, /masked contact details are shown to authorised managers/);
  assert.match(ui, /Import-source billing evidence \(not provider schedule confirmation\)/i);
});

test("matching preview and approval use a complete paginated Club profile and import evidence set", () => {
  assert.match(action, /async function loadCompleteIdentityEvidence/);
  assert.match(action, /count: "exact"/);
  assert.match(action, /\.order\("id", \{ ascending: true \}\)\.range\(from, to\)/);
  assert.match(action, /club_customers[\s\S]*preferred_location_id/);
  assert.match(action, /club_member_import_rows[\s\S]*home_location_id/);
  assert.match(action, /club_member_import_identities[\s\S]*source_member_reference,customer_id/);
  assert.match(action, /resolveGoCardlessImportCustomerIdentity/);
  assert.match(action, /async function readIdentityEvidence\(organisationId: string\)[\s\S]*loadCompleteIdentityEvidence\(organisationId\)/);
  assert.doesNotMatch(action, /limit\(5000\)/);
  assert.match(action, /matchingSummary: buildMatchingSummary/);
  assert.match(ui, /Club customer profiles retrieved/);
  assert.match(ui, /Imported evidence rows retrieved/);
  assert.match(ui, /Corroborated identity candidates/);
  assert.match(ui, /Potential duplicate identity groups/);
  assert.match(ui, /Select all eligible/);
  assert.match(ui, /Clear selected/);
  assert.match(ui, /Manual member selection/);
});

test("raw Club Manager GoCardless references are safely normalized for the existing mandate registration RPC", () => {
  assert.match(referenceMigration, /lower\(b\.source_system\)='clubmanager'/i);
  assert.match(referenceMigration, /gocardless_customer_id/);
  assert.match(referenceMigration, /gocardless_mandate_id/);
  assert.match(referenceMigration, /cardinality\(refs\.customer_refs\)=1/);
  assert.match(referenceMigration, /cardinality\(refs\.mandate_refs\)=1/);
  assert.match(referenceMigration, /raw source evidence is preserved unchanged/i);
  assert.match(action, /buildGoCardlessMandateOnlyCandidates/);
  assert.match(action, /club_import_verified_gocardless_arrangement/);
  assert.match(action, /club_import_verified_gocardless_arrangement_from_metadata/);
  assert.match(action, /club_import_gocardless_financial_batch/);
  assert.match(referenceMigration, /create or replace function public\.club_import_verified_gocardless_arrangement_from_metadata/);
  assert.match(referenceMigration, /gocardless\.metadata_identity_reference_recorded/);
});

test("bulk payment import reports validation categories without logging provider fields", () => {
  assert.match(action, /prepareGoCardlessFinancialImport/);
  assert.match(ui, /Rejected record checks/);
  assert.match(ui, /validationFailures/);
  assert.doesNotMatch(action, /console\.(?:log|error)\([^\n]*(?:payment|customer|mandate)Reference/i);
});

test("approved account-scoped GoCardless customer links associate existing transactions idempotently without coverage or collection changes", () => {
  assert.match(identityMigration, /unique \(organisation_id,provider_type,provider_account_key,provider_customer_reference\)/i);
  assert.match(identityMigration, /club_link_verified_gocardless_customers_bulk/);
  assert.match(identityMigration, /club_list_gocardless_customer_identity_links/);
  assert.match(identityMigration, /provider_transactions_associated/);
  assert.match(identityMigration, /collection_control/);
  assert.match(identityMigration, /coverage_changed',false/i);
  assert.match(identityMigration, /new\.provider_type<>'gocardless'/);
  assert.match(identityMigration, /new\.customer_id:=linked_customer_id;\s*new\.reconciliation_state:='matched'/);
  assert.match(identityMigration, /set customer_id=p_customer_id,reconciliation_state='matched'/);
  assert.match(identityMigration, /customer_id is not null and customer_id<>p_customer_id/i);
  assert.match(identityMigration, /club_gocardless_source_member_id/);
  assert.match(identityMigration, /'memberid','clubmanagermemberid','legacymemberid'/);
  assert.match(identityMigration, /if a\.provider_type='gocardless'[\s\S]*financial_transactions_linked',transaction_count/);
  assert.doesNotMatch(identityMigration, /provider_type='gocardless'[^;]*'MembershipNumber'|'MembershipNumber'[^;]*provider_type='gocardless'/i);
  const memberIdHelper = identityMigration.split("create or replace function public.club_gocardless_source_member_id")[1]?.split("$$;")[0] ?? "";
  assert.doesNotMatch(memberIdHelper, /membershipnumber|membershipid/i);
  assert.match(action, /bulkApproveGoCardlessCustomerIdentities/);
  assert.match(ui, /Review member match suggestions/);
  assert.match(ui, /Select all eligible/);
  assert.match(ui, /Clear selected/);
  assert.match(ui, /result\.failures/);
  assert.match(action, /offset \+= 25/);
  assert.match(action, /processed: linked \+ already_linked \+ failures\.length/);
  assert.match(ui, /Member matching summary/);
  assert.match(ui, /Approve member match/);
});

test("provider identity duplicates remain account-scoped while one local member can own historical provider records", () => {
  assert.match(duplicateIdentityMigration, /pg_get_constraintdef\(oid\)='UNIQUE \(organisation_id, provider_type, provider_account_key, customer_id\)'/);
  assert.match(duplicateIdentityMigration, /drop constraint %I/);
  assert.match(duplicateIdentityMigration, /UNIQUE \(organisation_id, provider_type, provider_account_key, provider_customer_reference\)/);
  assert.doesNotMatch(duplicateIdentityMigration, /and provider_account_key=p_account_key and customer_id=p_customer_id/);
  assert.doesNotMatch(duplicateIdentityMigration, /customer already has a different .* customer in this account/i);
  assert.match(duplicateIdentityMigration, /club_link_verified_stripe_customer/);
  assert.match(duplicateIdentityMigration, /club_link_verified_gocardless_customer/);
  assert.match(duplicateIdentityMigration, /from public\.club_provider_financial_transactions[\s\S]*customer_id<>p_customer_id/);
  assert.match(ui, /Review member match suggestions and duplicate groups/);
  assert.match(ui, /historical payments/);
  assert.match(ui, /mandates/);
  assert.match(ui, /already approved/);
  assert.match(action, /offset \+= 25/);
  assert.match(action, /failed: failures\.length, failures/);
  assert.match(ui, /outcome\.result\.failures/);
});

test("historical provider imports require paid-out evidence and never alter membership status or collection control", () => {
  assert.match(settlement, /p_provider_status is distinct from 'paid_out'/);
  assert.match(settlement, /collection_status='blocked'/);
  assert.match(settlement, /collection_created',false/);
  assert.match(settlement, /membership_status_changed',false/);
  assert.match(settlement, /membership_dates_changed',false/);
  assert.doesNotMatch(settlement, /update public\.club_memberships\s+set/i);
});

test("reconciliation RPC security metadata and narrow management grants are preserved", () => {
  assert.match(settlement, /security definer set search_path=pg_catalog,public/);
  assert.match(settlement, /f\.owner_name<>'postgres'/);
  assert.match(settlement, /has_function_privilege\('service_role',fn,'EXECUTE'\)/);
  assert.match(settlement, /has_function_privilege\('authenticated',fn,'EXECUTE'\)/);
  assert.match(settlement, /has_function_privilege\('anon',fn,'EXECUTE'\)/);
});
