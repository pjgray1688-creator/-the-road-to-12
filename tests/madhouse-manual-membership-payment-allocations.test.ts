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
  assert.match(migration, /payment_received_at timestamptz not null/);
  assert.match(migration, /p_receipt_date/);
  assert.match(migration, /p_external_reference/);
  assert.match(migration, /p_note/);
  assert.match(migration, /pg_advisory_xact_lock/);
  assert.match(migration, /idempotency_key text not null/);
  assert.match(migration, /This reference is already recorded in membership payment history/);
  assert.match(migration, /membership\.manual_payment_allocated/);
  assert.doesNotMatch(migration, /update public\.club_membership_billing_arrangements/);
  assert.doesNotMatch(migration, /insert into public\.club_provider_financial_transactions/);
});

test("overdue payments preserve the next period boundary and recalculate valid access atomically", () => {
  assert.match(migration, /next_period_start:=\(m\.ends_at at time zone 'Europe\/London'\)::date/);
  assert.match(migration, /p_period_start<>next_period_start/);
  assert.match(migration, /status=case when p_period_end>=current_date then 'active' else 'expired' end/);
  assert.match(migration, /update public\.club_entitlement_grants set starts_at=m\.starts_at,ends_at=paid_end/);
  assert.match(migration, /insert into public\.club_entitlement_grants/);
  assert.match(migration, /create or replace function public\.club_get_membership_management_detail/);
  assert.match(migration, /'kind','manual_allocation'/);
  assert.match(manager, /router\.refresh\(\)/);
  assert.match(manager, /same reference, total, date and note/);
  assert.match(manager, /Membership period starts/);
  assert.match(manager, /Actual date paid/);
  assert.match(manager, /monthlyPeriodEnd/);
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
