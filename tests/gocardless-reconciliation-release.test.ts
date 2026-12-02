import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const grants = readFileSync("supabase/migrations/2027-02-26-gocardless-member-choice-read-privileges.sql", "utf8");
const settlement = readFileSync("supabase/migrations/2027-02-27-gocardless-paid-out-settlement-semantics.sql", "utf8");
const action = readFileSync("app/club/payments/gocardless-reconciliation/actions.ts", "utf8");
const ui = readFileSync("components/gocardless-reconciliation-panel.tsx", "utf8");
const referenceMigration = readFileSync("supabase/migrations/2027-03-01-gocardless-import-reference-normalization.sql", "utf8");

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
