import assert from "node:assert/strict";
import { test } from "node:test";
import { previewClubManagerMigration } from "../lib/clubmanager-migration";

const activeRow = (MemberId: number, MembershipNumber: string, extra: Record<string, unknown> = {}) => ({
  MemberId, BranchId: 42925, MembershipNumber, MembershipType: "Monthly Membership", MemberType: "Adult",
  MembershipState: "Active", StartDate: "2025-01-01", Expires: null, ContractEndDate: null,
  RecurringPayments: 1, OverduePayments: 0, ModifiedDate: "2026-12-03T10:00:00Z", ...extra,
});
const wrapper = (venue: "Carlton" | "Rotherham", branchId: number, members: unknown[], extractedAt = "2026-12-03T10:00:00Z") => JSON.stringify({ venue, branchId, extractedAt, expectedMembers: members.length, completed: true, members, errors: [] });
const file = (name: string, contents: string) => ({ name, contents });

test("accepts current Active index schema and preserves unique legacy branch identity", async () => {
  const result = await previewClubManagerMigration([
    file("Carlton-Active-Member-Index.json", JSON.stringify([activeRow(10, "C-1"), activeRow(11, "C-2")])) ,
    file("Carlton-Remaining-Member-Arrangements.json", wrapper("Carlton", 42925, [activeRow(12, "C-3")])),
    file("Rotherham-Remaining-Member-Arrangements.json", wrapper("Rotherham", 29650, [activeRow(10, "R-1", { BranchId: 29650 })])),
  ], "2026-12-03T12:00:00Z");
  assert.equal(result.summary.distinctLegacyIdentities, 4);
  assert.equal(result.summary.rotherhamRows, 1);
  assert.equal(result.summary.carltonRows, 3);
  assert.equal(result.summary.activeIndexRows, 2);
  assert.equal(result.summary.activeInstructionsFilterStatusUnknown, 0);
  assert.equal(result.summary.operatorConfirmedActiveFilterRows, null, "partial fixtures must not claim the operator's complete population count");
});

test("keeps the operator-confirmed Rotherham Active count separate from missing identity evidence", async () => {
  const rotherham = Array.from({ length: 509 }, (_, index) => activeRow(index + 1, `R-${index + 1}`, { BranchId: 29650 }));
  const carltonActive = Array.from({ length: 102 }, (_, index) => activeRow(index + 1000, `C-${index + 1}`));
  const carltonOther = Array.from({ length: 102 }, (_, index) => activeRow(index + 2000, `C-X-${index + 1}`));
  const active = { ...rotherham[0], schedules: [{ PaymentRecurrenceId: "R-SCHEDULE", CheckDate: "2026-12-03", NextDate: "2027-01-03", EndDate: null, Amount: 30, Recurrence: "monthly", RecurrenceValue: 1, RecurrenceStatus: "Active", Deleted: false, Disabled: false, ScheduledAfterEnd: false, ChargePerLicense: false, LastDayOfMonth: false, EnrolmentId: 1, MemberId: 1, BranchId: 29650, MembershipStartDate: "2025-01-01", MembershipEndDate: null, MembershipTypeName: "Monthly" }] };
  const result = await previewClubManagerMigration([
    file("Carlton-Active-Member-Index.json", JSON.stringify(carltonActive)),
    file("Carlton-Remaining-Member-Arrangements.json", wrapper("Carlton", 42925, carltonOther)),
    file("Rotherham-Remaining-Member-Arrangements.json", wrapper("Rotherham", 29650, rotherham)),
    file("Rotherham-Recurring-Payment-Schedules.json", wrapper("Rotherham", 29650, [active])),
  ], new Date().toISOString(), { Rotherham: 120, Carlton: 102 });
  assert.equal(result.summary.activeIndexRows, 102);
  assert.equal(result.summary.operatorConfirmedActiveFilterRows, 222);
  assert.equal(result.summary.activeFilterIdentityCoverageGap, 120);
  assert.equal(result.summary.activeInstructionsFilterStatusUnknown, 1);
  assert.equal(result.summary.activeInstructionsOutsideFilter, 0);
});

test("reports original backup MemberType labels separately from the live Active-filter count", async () => {
  const backup = [
    '"MemberType","Forenames","Surname","MembershipNumber","EmailAddress","JoinedDate"',
    '"Active","Synthetic","Member","X1","synthetic@example.invalid","2020-01-01"',
    '"Cancelled","Synthetic","Member","X2","synthetic2@example.invalid","2020-01-01"',
  ].join("\n");
  const result = await previewClubManagerMigration([file("Backup.csv", backup)]);
  assert.equal(result.summary.activeIndexRows, 0);
  assert.equal(result.summary.operatorConfirmedActiveFilterRows, null);
  assert.equal(result.backupMemberTypes.find(item => item.label === "Active")?.count, 1);
  assert.equal(result.backupMemberTypes.find(item => item.label === "Cancelled")?.count, 1);
  assert.equal(JSON.stringify(result.safeReport).includes("synthetic@example.invalid"), false);
});

test("rejects cross-branch provenance and malformed structured rows without exposing their content", async () => {
  const privateName = "Private Member Name";
  const result = await previewClubManagerMigration([
    file("Carlton-Remaining-Member-Arrangements.json", wrapper("Carlton", 42925, [activeRow(13, "C-4", { Forenames: privateName })])),
    file("Rotherham-Recurring-Payment-Schedules.json", wrapper("Rotherham", 29650, [activeRow(13, "R-4", { BranchId: 42925, schedules: [{ PaymentRecurrenceId: "SECRET-RECURRENCE" }] })])),
  ]);
  assert.ok(result.summary.errors > 0);
  assert.equal(JSON.stringify(result.safeReport).includes(privateName), false);
  assert.equal(JSON.stringify(result.safeReport).includes("SECRET-RECURRENCE"), false);
});

test("counts repeated membership numbers as exceptions and keeps stable hashes on repeat preview", async () => {
  const source = file("Carlton-Remaining-Member-Arrangements.json", wrapper("Carlton", 42925, [activeRow(20, "DUP"), activeRow(21, "DUP")]));
  const first = await previewClubManagerMigration([source], "2026-12-03T12:00:00Z");
  const second = await previewClubManagerMigration([source], "2026-12-03T12:00:00Z");
  assert.equal(first.summary.duplicateMembershipNumbers, 2);
  assert.equal(first.sources[0].sha256, second.sources[0].sha256);
  assert.equal(first.sources[0].rows, 2);
});

test("preserves cash and prepaid entitlement labels as unresolved evidence, not inactive classifications", async () => {
  const rows = [
    activeRow(30, "CASH-30", { MembershipType: "Monthly cash", MembershipState: "Active", RecurringPayments: 0 }),
    activeRow(31, "PREPAID-31", { MembershipType: "Annual prepaid", MembershipState: "Active", RecurringPayments: 0 }),
    activeRow(32, "GOLD-32", { MembershipType: "Golden Ticket", MembershipState: "Active", RecurringPayments: 0 }),
  ];
  const result = await previewClubManagerMigration([file("Carlton-Remaining-Member-Arrangements.json", wrapper("Carlton", 42925, rows))]);
  assert.equal(result.membershipTypes.find(item => item.label === "Monthly cash")?.count, 1);
  assert.equal(result.membershipTypes.find(item => item.label === "Annual prepaid")?.count, 1);
  assert.equal(result.membershipTypes.find(item => item.label === "Golden Ticket")?.count, 1);
  assert.equal(result.summary.activeInstructions, 0);
});

test("removes embedded markup from source membership labels before showing aggregate results", async () => {
  const result = await previewClubManagerMigration([file("Carlton-Remaining-Member-Arrangements.json", wrapper("Carlton", 42925, [activeRow(34, "C-34", { MembershipType: '<div onclick="alert(1)">Monthly</div>' })]))]);
  assert.equal(result.membershipTypes[0].label, "Monthly");
  assert.equal(JSON.stringify(result.safeReport).includes("onclick"), false);
});

test("parses actual Club Manager payment-method and recurrence fields without returning sensitive references", async () => {
  const member = activeRow(40, "C-40", {
    schedules: [{ PaymentRecurrenceId: "SECRET-SCHEDULE", CheckDate: "2026-12-03", NextDate: "2027-01-01", EndDate: null, Amount: 32.5, Recurrence: "monthly", RecurrenceValue: 1, RecurrenceStatus: "Active", Deleted: false, Disabled: false, ScheduledAfterEnd: false, ChargePerLicense: false, LastDayOfMonth: false, EnrolmentId: 4, MemberId: 40, BranchId: 42925, MembershipStartDate: "2025-01-01", MembershipEndDate: null, MembershipTypeName: "Monthly", PaymentGatewayId: 15, PaymentGatewayName: "GoCardless" }],
  });
  const method = { PaymentMethodId: "SECRET-METHOD", MemberId: 40, BranchId: 42925, PaymentGatewayId: 15, PaymentGateway: "GoCardless", GatewayType: "Direct Debit", PaymentMethodUse: "Fees And Purchases", IsAdhoc: false, Disabled: false, IsCancelled: false, IsDeleted: false, IsExpired: false, Failures: 0, Created: "2025-01-01", CanSupplyPayments: true, HasReference: true, MandateReference: "SECRET-MANDATE" };
  const result = await previewClubManagerMigration([
    file("Carlton-Recurring-Payment-Schedules.json", wrapper("Carlton", 42925, [{ ...member, paymentMethods: undefined }])),
    file("Carlton-Payment-Methods.json", wrapper("Carlton", 42925, [{ MemberId: 40, BranchId: 42925, paymentMethods: [method] }])),
  ]);
  assert.equal(result.summary.scheduleRows, 1);
  assert.equal(result.summary.activeInstructions, 1);
  assert.equal(result.summary.paymentMethodRows, 1);
  assert.equal(result.summary.feeCapableMethods, 1);
  assert.equal(JSON.stringify(result.safeReport).includes("SECRET-MANDATE"), false);
  assert.equal(JSON.stringify(result.safeReport).includes("SECRET-METHOD"), false);
});

test("uses explicit UK expiry dates to flag active recurrence after membership expiry", async () => {
  const schedule = { PaymentRecurrenceId: "SECRET-SCHEDULE", CheckDate: "03/12/2026", NextDate: "10/12/2026", EndDate: null, Amount: 25, Recurrence: "monthly", RecurrenceValue: 1, RecurrenceStatus: "Active", Deleted: false, Disabled: false, ScheduledAfterEnd: false, ChargePerLicense: false, LastDayOfMonth: false, EnrolmentId: 4, MemberId: 50, BranchId: 29650, MembershipStartDate: "01/01/2025", MembershipEndDate: "31/12/2025", MembershipTypeName: "Monthly", PaymentGatewayId: 1, PaymentGatewayName: "GoCardless" };
  const result = await previewClubManagerMigration([file("Rotherham-Recurring-Payment-Schedules.json", wrapper("Rotherham", 29650, [activeRow(50, "R-50", { BranchId: 29650, Expires: "31/10/2026", schedules: [schedule] })]))], "2026-12-03T12:00:00Z");
  assert.equal(result.summary.activeInstructionsForExpiredMemberships, 1);
});

test("detects zero-value instructions in the exported pound-denominated amount format", async () => {
  const schedule = { PaymentRecurrenceId: "S-51", CheckDate: "03/12/2026", NextDate: "10/12/2026", EndDate: null, Amount: "£0.00", Recurrence: "monthly", RecurrenceValue: 1, RecurrenceStatus: "Active", Deleted: false, Disabled: false, ScheduledAfterEnd: false, ChargePerLicense: false, LastDayOfMonth: false, EnrolmentId: 4, MemberId: 51, BranchId: 29650, MembershipStartDate: "01/01/2025", MembershipEndDate: null, MembershipTypeName: "Monthly" };
  const result = await previewClubManagerMigration([file("Rotherham-Recurring-Payment-Schedules.json", wrapper("Rotherham", 29650, [activeRow(51, "R-51", { BranchId: 29650, schedules: [schedule] })]))]);
  assert.equal(result.summary.zeroValueInstructions, 1);
});

test("reports missing cash, prepaid, lifetime, complimentary, household and special-arrangement evidence", async () => {
  const result = await previewClubManagerMigration([]);
  for (const label of ["Dedicated cash payer list", "Annual/prepaid membership list", "Lifetime/Golden Ticket evidence list", "Complimentary/staff entitlement list", "Household/special arrangement list"]) {
    assert.ok(result.summary.missingEvidenceSources.includes(label));
  }
});
