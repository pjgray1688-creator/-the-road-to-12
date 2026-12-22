import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const migration = read("../supabase/migrations/2027-04-01-madhouse-manual-membership-payment-allocations.sql");
const action = read("../app/club/members/actions.ts");
const manager = read("../components/club-membership-manager.tsx");
const profile = read("../app/club/members/[userId]/page.tsx");
const layout = read("../components/club-member-profile-layout.tsx");

test("staff payment allocation records actual receipts once and caps split allocations", () => {
  assert.match(migration, /club_manual_membership_payment_receipts/);
  assert.match(migration, /club_manual_membership_payment_allocations/);
  assert.match(migration, /on public\.club_manual_membership_payment_receipts\(organisation_id,lower\(btrim\(external_reference\)\)\)/);
  assert.match(migration, /allocated_total\+p_amount_minor>receipt\.amount_minor/);
  assert.match(migration, /p_method not in \('cash','bank_transfer','external_card'\)/);
  assert.match(migration, /m\.status not in \('active','expired'\)/);
  assert.match(migration, /m\.end_requested_at is not null/);
  assert.match(migration, /payment_received_at timestamptz not null/);
  assert.match(migration, /p_receipt_date/);
  assert.match(migration, /p_external_reference/);
  assert.match(migration, /p_note/);
  assert.match(migration, /pg_advisory_xact_lock/);
  assert.match(migration, /idempotency_key text not null/);
  assert.match(migration, /This reference is already recorded in membership payment history/);
  assert.match(migration, /membership\.manual_payment_allocated/);
  assert.match(migration, /coverage_already_present/);
  assert.match(migration, /responsible_payer_customer_id is distinct from p_customer_id/);
  assert.match(migration, /Payment amount or period does not match the membership terms/);
  assert.match(migration, /club_list_finance_membership_cash_receipts_secure/);
  assert.doesNotMatch(migration, /update public\.club_memberships[^;]*updated_at/s);
  assert.doesNotMatch(migration, /update public\.club_membership_billing_arrangements/);
  assert.doesNotMatch(migration, /insert into public\.club_provider_financial_transactions/);
});

test("overdue payments preserve the next period boundary and recalculate valid access atomically", () => {
  assert.match(migration, /next_period_start:=\(m\.ends_at at time zone 'Europe\/London'\)::date/);
  assert.match(migration, /p_period_start<>next_period_start/);
  assert.match(migration, /status=case when greatest\(m\.ends_at,paid_end\)>now\(\) then 'active' else 'expired' end/);
  assert.match(migration, /set ends_at=greatest\(coalesce\(ends_at,paid_end\),paid_end\)/);
  assert.match(migration, /insert into public\.club_entitlement_grants/);
  assert.match(migration, /create or replace function public\.club_get_membership_management_detail/);
  assert.match(migration, /'kind','manual_allocation'/);
  assert.match(manager, /router\.refresh\(\)/);
  assert.match(manager, /One receipt can fund separate membership allocations/);
  assert.match(manager, /Membership period starts/);
  assert.match(manager, /Actual date paid/);
  assert.match(manager, /monthlyPeriodEnd/);
  assert.match(manager, /detail\.shared_contract_terms\?\.responsible_payer_customer_id/);
  assert.match(manager, /!detail\.shared_contract/);
  const manualAction = action.slice(action.indexOf("export async function recordManualMembershipPaymentAllocationAction"));
  assert.doesNotMatch(manualAction, /periodStart > input\.receiptDate/);
});

test("legacy allocation and reversal avoid nonexistent membership updated_at", () => {
  const legacy = read("../supabase/migrations/2027-03-31-madhouse-legacy-payment-coverage-allocation.sql");
  assert.doesNotMatch(legacy, /update public\.club_memberships[^;]*updated_at/s);
  assert.match(legacy, /end_requested_at is not null/);
  assert.match(legacy, /shared\.responsible_payer_customer_id=customer_row\.id/);
});

test("member profiles expose payment, edit and history actions for expired and historical memberships", () => {
  assert.match(manager, /Record payment/);
  assert.match(manager, /Edit membership/);
  assert.match(manager, /View payment history/);
  assert.match(manager, /detail\.status !== "cancelled"/);
  assert.match(manager, /bank_transfer/);
  assert.match(manager, /external_card/);
  assert.match(profile, /club_list_member_membership_management_details/);
  assert.match(layout, /canRecordCash=\{canRecordCashForCurrent\}/);
});

test("server action requires existing staff capabilities and only calls the atomic allocation RPC", () => {
  const manualAction = action.slice(action.indexOf("export async function recordManualMembershipPaymentAllocationAction"));
  assert.match(manualAction, /context\.role\)/);
  assert.match(manualAction, /memberships\.manage/);
  assert.match(manualAction, /payments\.record_cash/);
  assert.match(manualAction, /club_record_manual_membership_payment_allocation/);
  assert.match(manualAction, /revalidatePath\("\/club\/members", "layout"\)/);
  assert.doesNotMatch(manualAction, /fetch\(|stripe\.subscriptions|gocardless/);
});

test("migration checksum is derived from the exact committed SQL bytes", () => {
  const checksum = createHash("sha256").update(migration).digest("hex");
  const manifest = read("../supabase/deployment/2026-12-20-madhouse-production-launch-manifest.md");
  assert.ok(manifest.includes(checksum), `launch manifest must record ${checksum}`);
});

test("installed settled-payment helper is forward reconciled without replay or false checksum registration", () => {
  const reconcile = read("../supabase/migrations/2027-04-02-madhouse-settled-payment-coverage-production-reconciliation.sql");
  const registration = read("../supabase/deployment/2027-04-02-madhouse-settled-payment-coverage-reconciliation-registration.sql");
  assert.match(reconcile, /1349b9bfdce3e61842d25c0df72156b4/);
  assert.match(reconcile, /does not replay the 2027-03-30/);
  assert.match(registration, /2027-04-02-madhouse-settled-payment-coverage-production-reconciliation\.sql/);
  assert.match(registration, /2027-03-30 migration was not replayed/);
  assert.doesNotMatch(registration, /2027-03-30-production-madhouse-settled-payment-coverage-replay\.sql',v_checksum/);
});
