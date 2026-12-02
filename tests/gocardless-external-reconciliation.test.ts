import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const sql = readFileSync("supabase/migrations/2027-02-24-gocardless-external-arrangement-reconciliation.sql", "utf8");
const actions = readFileSync("app/club/payments/gocardless-reconciliation/actions.ts", "utf8");
const ui = readFileSync("components/gocardless-reconciliation-panel.tsx", "utf8");
const provider = readFileSync("lib/gocardless-account-reconciliation.ts", "utf8");

test("external arrangements are audited and permanently excluded from R12 collection claims", () => {
  assert.match(sql, /collection_control in \('r12','external'\)/);
  assert.match(sql, /collection_status,collection_control[\s\S]*'blocked','external'/);
  assert.match(sql, /a\.collection_control=''r12''/);
  assert.match(sql, /club_link_verified_gocardless_arrangement[\s\S]*collection_control=''external''[\s\S]*collection_status=''blocked''/);
  assert.match(sql, /new\.provider_account_key is distinct from old\.provider_account_key/);
  assert.match(sql, /collection_control=''external'' then ''blocked''/);
  assert.match(sql, /gocardless\.external_arrangement_registered/);
  assert.match(sql, /service_role/);
  assert.match(sql, /revoke all on function public\.club_import_verified_gocardless_arrangement[\s\S]*from public,anon,authenticated/);
});

test("mandate-event patch preserves event-status semantics and blocks external collections", () => {
  assert.match(sql, /mandate_ready_state text := 'collection_status=case when p_provider_status=''active'' then ''ready'' else ''blocked'' end'/);
  assert.match(sql, /mandate_guarded_state text := 'collection_status=case when collection_control=''external'' then ''blocked'' when p_provider_status=''active'' then ''ready'' else ''blocked'' end'/);
  assert.match(sql, /if position\(mandate_ready_state in definition\)=0 then raise exception 'GoCardless mandate arrangement state update differs from the reviewed version'/);
  assert.match(sql, /if position\(mandate_guarded_state in pg_get_functiondef\(fn\)\)=0 then raise exception 'GoCardless mandate external guard postflight failed'/);
  assert.match(sql, /^--[^\n]*\n--[^\n]*\n--[^\n]*\nbegin;/);
  assert.match(sql, /commit;\s*$/);
});

test("verified history import records only provider-paid-out payments and explicit audited coverage", () => {
  assert.match(sql, /p_provider_status not in \('confirmed','paid_out'\)/);
  assert.match(sql, /p_coverage_end_at<=p_coverage_start_at/);
  assert.match(sql, /provider_payment_reference,p_provider_status/);
  assert.match(sql, /gocardless\.historical_payment_imported/);
  assert.match(sql, /membership_status_changed',false/);
  assert.match(sql, /membership_dates_changed',false/);
  assert.match(sql, /collection_created',false/);
  assert.match(actions, /row\.status === "confirmed" \|\| row\.status === "paid_out"/);
  assert.match(actions, /club_import_verified_gocardless_payment/);
  assert.doesNotMatch(actions, /club_memberships"\)\.update/);
});

test("pending payments are recorded as external obligations only, then can be upgraded once settled", () => {
  assert.match(sql, /club_register_gocardless_pending_payment/);
  assert.match(sql, /p_provider_status not in \('pending_submission','submitted'\)/);
  assert.equal((sql.match(/pg_catalog\.pg_advisory_xact_lock\(pg_catalog\.hashtext\(p_organisation_id::text\),pg_catalog\.hashtext\(p_provider_payment_reference\)\)/g) ?? []).length, 2);
  assert.match(sql, /'payment_pending',[\s\S]*p_provider_payment_reference,p_provider_status/);
  assert.match(sql, /payment_record_created',false/);
  assert.match(sql, /duplicate_row\.state='payment_pending'[\s\S]*pending_upgraded',true/);
  assert.match(actions, /\["pending_submission", "submitted"\]/);
  assert.match(actions, /club_register_gocardless_pending_payment/);
  assert.match(ui, /Register existing pending payment/);
  assert.doesNotMatch(actions, /club_memberships"\)\.update/);
});

test("only active verified memberships are offered for external arrangement mapping", () => {
  assert.match(actions, /\.eq\("status", "active"\)/);
  assert.match(sql, /m\.status is distinct from 'active'/);
});

test("external mapping uses explicit verified identity/provider references and never email or name matching", () => {
  assert.match(actions, /retrieveGoCardlessAccountResources\(account\)/);
  assert.match(actions, /providerPlanReference/);
  assert.match(actions, /customerIdentityResult/);
  assert.match(sql, /club_membership_holders where membership_id=m\.id[\s\S]*user_id=c\.user_id/);
  assert.match(sql, /Shared or multi-holder memberships require individual review/);
  assert.doesNotMatch(actions, /\.ilike\("email"|\.eq\("email"|display_name.*provider/);
  assert.match(ui, /Select the exact member after identity checks/);
  assert.match(ui, /Evidence and reason/);
});

test("settled payment import is idempotent and cannot create a provider request", () => {
  assert.match(sql, /provider_payment_reference=p_provider_payment_reference for update/);
  assert.match(sql, /already_imported/);
  assert.match(sql, /historical-import:'\|\|p_account_key\|\|':'\|\|p_provider_payment_reference/);
  assert.doesNotMatch(actions, /fetch\([^)]*\/payments|\/payments[^\n]*method:\s*"POST"/);
  assert.match(ui, /does not create a mandate, payment, future collection or membership access/);
});

test("subscription metadata carries exact next due, cadence and plan reference into review candidates", () => {
  assert.match(provider, /next_payment_date/);
  assert.match(provider, /interval_unit/);
  assert.match(actions, /importCandidates/);
  assert.match(actions, /providerPlanReference: subscription\.id/);
  assert.match(ui, /Active subscription mappings available/);
});

test("reconciliation result exposes safe account response status, page and build evidence", () => {
  assert.match(provider, /httpStatus = response\.status/);
  assert.match(provider, /pages: number; records: number/);
  assert.match(actions, /GoCardless reconciliation completed/);
  assert.match(ui, /HTTP \$\{account\.reads\.customers\.httpStatus/);
  assert.match(ui, /build \{result\.deployment\}/);
});
