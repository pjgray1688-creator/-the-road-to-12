import assert from "node:assert/strict";
import { test } from "node:test";
import { prepareClubManagerScheduleEvidence } from "../lib/clubmanager-schedule-staging";
import { readFileSync } from "node:fs";

const organisationId = "33333333-3333-4333-8333-333333333333";
const member = { MemberId: "private-member-sensitive", BranchId: 29650, MemberType: "Member", MembershipState: 1, paymentMethods: [], schedules: [{ PaymentRecurrenceId: 9901, MemberId: "private-member-sensitive", BranchId: 29650, CheckDate: "2027-04-08", NextDate: "2027-04-10", EndDate: "", Amount: "32.50", Recurrence: "Monthly", RecurrenceValue: 1, RecurrenceName: "Monthly", RecurrenceStatus: "Active", Deleted: false, Disabled: false, ScheduledAfterEnd: false, ChargePerLicense: false, LastDayOfMonth: false, EnrolmentId: 123, MembershipStartDate: "2025-01-01", MembershipEndDate: "", MembershipTypeName: "Monthly membership" }] };
const source = (overrides: Record<string, unknown> = {}) => ({ name: "Rotherham-Recurring-Payment-Schedules.json", contents: JSON.stringify({ venue: "Rotherham", branchId: "29650", extractedAt: "2027-03-01T10:00:00.000Z", completed: true, errors: [], members: [member], ...overrides }) });

test("persistence of private legacy evidence has a separate disabled-by-default server gate", () => {
  const actions = readFileSync("app/club/membership-billing/handover/actions.ts", "utf8");
  assert.match(actions, /R12_CLUB_MANAGER_MIGRATION_STAGING_ENABLED !== "true"/);
});

test("legacy recurrence evidence stages with stable identity and separate source dates while remaining blocked", () => {
  const prepared = prepareClubManagerScheduleEvidence([source()], organisationId);
  assert.equal(prepared.rows.length, 1);
  assert.equal(prepared.rows[0].sourceScheduleId, "clubmanager:29650:9901");
  assert.equal(prepared.rows[0].schedule.provider, "unknown");
  assert.equal(prepared.rows[0].schedule.nextVerifiedCollection, "");
  const sourceEvidence = prepared.rows[0].schedule.sourceEvidence as Record<string, unknown>;
  assert.equal(sourceEvidence.CheckDate, "2027-04-08");
  assert.equal(sourceEvidence.NextDate, "2027-04-10");
  assert.ok(prepared.rows[0].validationIssues.length >= 4);
  assert.match(prepared.rows[0].reviewExclusions.join(" "), /never auto-collected|never auto-collected/i);
  assert.equal(prepared.manifest[0].branchId, "29650");
});

test("repeat source produces stable hashes and retains the legacy identity only in the protected staging payload", () => {
  const files = [source()];
  const first = prepareClubManagerScheduleEvidence(files, organisationId);
  const again = prepareClubManagerScheduleEvidence(files, organisationId);
  assert.equal(first.aggregateFingerprint, again.aggregateFingerprint);
  assert.equal(first.rows[0].fingerprint, again.rows[0].fingerprint);
  assert.equal((first.rows[0].schedule.legacyIdentity as Record<string, unknown>).memberId, "private-member-sensitive");
});

test("invalid branch attribution, incomplete extracts, and conflicting recurrence identities are rejected", () => {
  assert.throws(() => prepareClubManagerScheduleEvidence([{ ...source(), name: "Sensitive Member-Recurring-Payment-Schedules.json" }], organisationId), /Invalid or duplicate source/);
  assert.throws(() => prepareClubManagerScheduleEvidence([source({ branchId: "42925" })], organisationId), /provenance|identity/);
  assert.throws(() => prepareClubManagerScheduleEvidence([source({ completed: false })], organisationId), /provenance/);
  const conflict = { ...member, schedules: [...member.schedules, { ...member.schedules[0], Amount: "40.00" }] };
  assert.throws(() => prepareClubManagerScheduleEvidence([source({ members: [conflict] })], organisationId), /Conflicting duplicate/);
});
