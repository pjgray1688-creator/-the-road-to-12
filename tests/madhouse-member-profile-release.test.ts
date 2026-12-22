import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (path: string) => readFileSync(path, "utf8");
const hotfix = read("supabase/migrations/2027-04-04-madhouse-profile-payments-and-ledger-ux.sql");
const manager = read("components/club-membership-manager.tsx");
const layout = read("components/club-member-profile-layout.tsx");
const notes = read("components/club-member-staff-notes.tsx");
const linked = read("app/club/members/[userId]/page.tsx");
const unlinked = read("app/club/members/customer/[customerId]/page.tsx");
const action = read("app/club/members/actions.ts");
const profileCss = read("components/club-member-profile-layout.module.css");

test("profile payment period fallback uses inclusive Europe/London dates from actual payment rows", () => {
  assert.match(hotfix, /o\.coverage_end_at at time zone 'Europe\/London'\)::date-1/);
  assert.match(hotfix, /join public\.club_membership_billing_payments pay/);
  assert.doesNotMatch(hotfix, /coalesce\(nullif\(to_jsonb\(pay\)->>'paid_through_date',''\)::date,o\.coverage_end_at::date\)/);
});

test("named individual monthly products retain monthly terms without billing arrangements", () => {
  assert.match(hotfix, /case when lower\(btrim\(product\.name\)\) in \('standard monthly','concession monthly','off peak'\) then 'monthly' end/);
  assert.match(hotfix, /resolved_frequency:=coalesce\(expected_frequency/);
  assert.match(hotfix, /club_next_membership_billing_due\(p_period_start::timestamp at time zone 'Europe\/London',resolved_frequency\)/);
  assert.match(read("tests/sql/member-household-billing-lifecycle.sql"), /monthly-fallback-without-arrangement/);
});

test("staff can explicitly create or allocate a receipt with an internal receipt id", () => {
  assert.match(manager, /New receipt/);
  assert.match(manager, /Allocate existing receipt/);
  assert.match(manager, /receipt\.remaining_minor/);
  assert.match(hotfix, /p_existing_receipt_id uuid/);
  assert.match(hotfix, /club_list_available_manual_membership_payment_receipts/);
  assert.match(hotfix, /matching receipt already exists; select it/);
  assert.match(hotfix, /lower\(payment_reference\) in \('unknown','n\/a','none','not provided','no reference'\)/);
  assert.match(action, /p_existing_receipt_id: input\.existingReceiptId \?\? null/);
});

test("linked and imported customer profiles share notes and available receipt workflows", () => {
  for (const page of [linked, unlinked]) {
    assert.match(page, /club_get_member_staff_notes/);
    assert.match(page, /club_list_available_manual_membership_payment_receipts/);
    assert.match(page, /staffNotes=\{staffNotes\}/);
  }
  assert.match(layout, /<ClubMemberStaffNotes/);
  assert.match(profileCss, /grid-template-columns: minmax\(0, 1fr\)/);
});

test("staff notes persist categories, pin state, actor and revision history behind staff RPC checks", () => {
  assert.match(hotfix, /create table if not exists public\.club_member_staff_notes/);
  assert.match(hotfix, /create table if not exists public\.club_member_staff_note_revisions/);
  assert.match(hotfix, /new\.updated_by/);
  assert.match(hotfix, /club_capability_allowed\(p_organisation_id,auth\.uid\(\),'memberships\.manage'\)/);
  assert.match(hotfix, /grant execute on function public\.club_save_member_staff_note/);
  assert.match(notes, /History/);
  assert.match(notes, /Created by \{item\.note\.created_by_name/);
});
