import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const sql = readFileSync("supabase/migrations/2027-02-28-gocardless-financial-reconciliation-workflow.sql", "utf8");
const actions = readFileSync("app/club/payments/gocardless-reconciliation/actions.ts", "utf8");
const finance = readFileSync("app/club/payments/page.tsx", "utf8");
const profile = readFileSync("components/club-member-profile-layout.tsx", "utf8");
const customerPage = readFileSync("app/club/members/customer/[customerId]/page.tsx", "utf8");
const panel = readFileSync("components/gocardless-reconciliation-panel.tsx", "utf8");
const batchRpc = sql.split("create or replace function public.club_import_gocardless_financial_batch(")[1]?.split("create or replace function public.club_sync_gocardless_transaction_status()")[0] ?? "";

test("mandate-only GoCardless schedules create externally controlled arrangements without subscription IDs", () => {
  assert.match(sql, /p_provider_plan_reference text/);
  assert.match(sql, /p_provider_plan_reference is not null and p_provider_plan_reference !~ '\^SB/);
  assert.match(sql, /collection_control,schedule_source,anniversary_established_at/);
  assert.match(sql, /'external','imported_contract'/);
  assert.match(sql, /'collection_status','blocked'/);
  assert.match(sql, /where membership_id=m\.id and organisation_id=p_organisation_id/);
  assert.match(sql, /h\.customer_id=p_customer_id/);
  assert.match(sql, /club_billing_gc_mandate_reference_uq/);
  assert.match(sql, /where provider_type='gocardless' and provider_account_key is not null and provider_subscription_reference is not null/);
});

test("bulk historical snapshots preserve statuses and upsert once per account-scoped provider payment", () => {
  assert.match(sql, /unique \(organisation_id,provider_type,provider_account_key,provider_transaction_reference\)/);
  assert.match(sql, /on conflict\(organisation_id,provider_type,provider_account_key,provider_transaction_reference\)/);
  assert.match(sql, /provider_status=excluded\.provider_status/);
  assert.match(sql, /status_value not in \('created'.*'confirmed','paid_out','failed','cancelled','charged_back','refunded'/s);
  assert.match(sql, /updated_value<=existing\.provider_status_updated_at/);
  assert.match(sql, /updated_count integer:=0/);
  assert.match(sql, /on conflict\(organisation_id,provider_type,provider_account_key,provider_transaction_reference\)/);
  assert.doesNotMatch(batchRpc, /club_membership_billing_(?:obligations|payments)/);
  assert.doesNotMatch(batchRpc, /update public\.club_memberships/);
  assert.match(actions, /retrieveGoCardlessAccountResources\(account\)/);
  assert.match(actions, /club_import_gocardless_financial_batch/);
  assert.match(sql, /provider_write',false/);
});

test("approved arrangements attach previously imported transactions by exact account/customer/mandate references", () => {
  assert.match(sql, /update public\.club_provider_financial_transactions[\s\S]*provider_account_key=p_account_key[\s\S]*provider_customer_reference=p_provider_customer_reference[\s\S]*provider_mandate_reference=p_provider_mandate_reference[\s\S]*reconciliation_state='matched'/);
  assert.match(sql, /foreign key \(arrangement_id,organisation_id\)/);
  assert.match(sql, /foreign key \(membership_id,organisation_id\)/);
  assert.match(sql, /foreign key \(customer_id,organisation_id\)/);
});

test("signed account webhook observations advance imported mandate-only payment snapshots idempotently", () => {
  assert.match(sql, /create trigger club_sync_gocardless_account_payment_observation after insert on public\.club_gocardless_account_events/);
  assert.match(sql, /provider_account_key=new\.account_key and t\.provider_transaction_reference=new\.resource_id/);
  assert.match(sql, /t\.provider_customer_reference is not distinct from new\.customer_id/);
  assert.match(sql, /new\.occurred_at>t\.provider_status_updated_at/);
  assert.match(sql, /never creates a transaction row from webhook metadata alone/);
  assert.match(sql, /revoke all on function public\.club_sync_gocardless_account_payment_observation\(\) from public,anon,authenticated,service_role/);
});

test("provider transactions are visible in existing Finance and member payment history projections", () => {
  assert.match(finance, /club_list_gocardless_finance_transactions/);
  assert.match(finance, /provider_paid_out_minor/);
  assert.match(finance, /Paid out by GoCardless is shown as provider-paid, not as bank settlement/);
  assert.match(customerPage, /club_list_customer_gocardless_transactions/);
  assert.match(profile, /GoCardless payment history/);
  assert.match(finance, /p_limit:3000/);
  assert.match(sql, /club_capability_allowed\(p_organisation_id,auth\.uid\(\),'finance\.view'\)/);
  assert.match(sql, /'payments\.take'\)/);
});

test("imports and arrangements are server-authorized, audited, tenant-scoped and cannot enable collection workers", () => {
  assert.match(sql, /auth\.role\(\)<>'service_role'/);
  assert.match(sql, /p_organisation_id is distinct from 'fa44592a-1593-4ad3-a621-63a4a4bcbceb'/);
  assert.match(sql, /gocardless\.provider_financial_batch_imported/);
  assert.match(sql, /gocardless\.external_arrangement_registered/);
  assert.match(sql, /'collection_control','external'/);
  assert.match(sql, /'collection_status','blocked'/);
  assert.match(sql, /provider_authority_state,collection_status,[\s\S]*'active','active','blocked','external'/);
  assert.match(actions, /\["owner", "gym_admin"\]/);
});

test("bulk mandate approval is exact-reference reviewed and payment import remains available without coverage choices", () => {
  assert.match(actions, /approveMandateOnlyGoCardlessMappings/);
  assert.match(actions, /buildGoCardlessMandateOnlyCandidates/);
  assert.match(panel, /Bulk approve exact Club Manager mandate matches/);
  assert.match(panel, /window\.confirm\(`Approve and record/);
  const paymentImportBlock = panel.split('<details className="club-detail-row"><summary><strong>Import provider payment history</strong>')[1]?.split("</details>")[0];
  assert.ok(paymentImportBlock, "bulk financial import action is rendered");
  assert.doesNotMatch(paymentImportBlock, /membershipChoicesAvailable/);
  assert.match(batchRpc, /charge_value:=nullif\(item->>'charge_date',''\)::date/);
  assert.doesNotMatch(batchRpc, /paid_through|coverage_start|coverage_end|club_memberships"\)\.update/);
});
