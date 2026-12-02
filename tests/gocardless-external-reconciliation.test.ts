import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const sql = readFileSync("supabase/migrations/2027-02-24-gocardless-external-arrangement-reconciliation.sql", "utf8");
const settlementSql = readFileSync("supabase/migrations/2027-02-27-gocardless-paid-out-settlement-semantics.sql", "utf8");
const actions = readFileSync("app/club/payments/gocardless-reconciliation/actions.ts", "utf8");
const ui = readFileSync("components/gocardless-reconciliation-panel.tsx", "utf8");
const provider = readFileSync("lib/gocardless-account-reconciliation.ts", "utf8");
const finance = readFileSync("app/club/payments/page.tsx", "utf8");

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
  assert.match(settlementSql, /p_provider_status is distinct from 'paid_out'/);
  assert.match(settlementSql, /p_coverage_end_at<=p_coverage_start_at/);
  assert.match(settlementSql, /provider_payment_reference,p_provider_status/);
  assert.match(settlementSql, /gocardless\.historical_payment_imported/);
  assert.match(settlementSql, /membership_status_changed',false/);
  assert.match(settlementSql, /membership_dates_changed',false/);
  assert.match(settlementSql, /collection_created',false/);
  assert.match(actions, /row\.status === "paid_out"/);
  assert.match(actions, /club_import_verified_gocardless_payment/);
  assert.doesNotMatch(actions, /club_memberships"\)\.update/);
});

test("pending payments are recorded as external obligations only, then can be upgraded once settled", () => {
  assert.match(settlementSql, /club_register_gocardless_pending_payment/);
  assert.match(settlementSql, /p_provider_status not in \('pending_submission','submitted','confirmed'\)/);
  assert.equal((settlementSql.match(/pg_catalog\.pg_advisory_xact_lock\(pg_catalog\.hashtext\(p_organisation_id::text\),pg_catalog\.hashtext\(p_provider_payment_reference\)\)/g) ?? []).length, 2);
  assert.match(settlementSql, /'payment_pending',[\s\S]*p_provider_payment_reference,p_provider_status/);
  assert.match(settlementSql, /payment_record_created',false/);
  assert.match(settlementSql, /duplicate_row\.state='payment_pending'[\s\S]*pending_upgraded',true/);
  assert.match(actions, /\["pending_submission", "submitted", "confirmed"\]/);
  assert.match(actions, /club_register_gocardless_pending_payment/);
  assert.match(ui, /Import provider payment history/);
  assert.match(ui, /Import current transaction states from both read-only accounts/);
  assert.doesNotMatch(actions, /club_memberships"\)\.update/);
});

test("confirmed GoCardless payments do not create receipts, extend coverage or regress paid-out state", () => {
  assert.match(settlementSql, /if p_provider_status in \('created','submitted','confirmed'\) then[\s\S]*if was_settled then[\s\S]*'transition_ignored',true/);
  assert.match(settlementSql, /elsif p_provider_status='paid_out' then[\s\S]*if not was_settled then[\s\S]*insert into public\.club_membership_billing_payments/);
  assert.match(settlementSql, /settled',p_provider_status='paid_out'/);
  assert.match(finance, /paid out by GoCardless is shown as provider-paid, not as bank settlement/i);
  assert.match(finance, /Confirmed and pending amounts are not counted as received revenue/);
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
  assert.match(ui, /Bulk approve exact Club Manager mandate matches/);
  assert.match(ui, /Review evidence and reason/);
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
