import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { uniqueMemberEntitlements } from "../lib/club-member-entitlement-view";

const read = (path: string) => readFileSync(path, "utf8");

test("member profile hides repeated gym grant rows and collapses identical benefit labels", () => {
  const rows = uniqueMemberEntitlements([
    { id: "gym-1", entitlementKey: "gym_access", scope: "locations", locationIds: ["rotherham"] },
    { id: "gym-2", entitlementKey: "gym_access", scope: "locations", locationIds: ["carlton"] },
    { id: "class-1", entitlementKey: "class_credit", scope: "organisation", allowance: { quantity: 4, period: "month" } },
    { id: "class-2", entitlementKey: "class_credit", scope: "organisation", allowance: { quantity: 4, period: "month" } },
    { id: "discount-1", entitlementKey: "shop_discount", scope: "organisation", discount: { percent: 10 } },
  ]);

  assert.deepEqual(rows.map(row => row.id), ["class-1", "discount-1"]);
});

test("member profile exposes guarded payment and edit controls on expired history without access controls there", () => {
  const layout = read("components/club-member-profile-layout.tsx");
  const history = layout.slice(layout.indexOf("Membership history"), layout.indexOf("PAYMENTS &amp; PURCHASES"));
  assert.match(layout, /currentDetail && customerId \? <ClubMembershipManager/);
  assert.match(layout, /canRecordCash=\{canRecordCashForCurrent\}/);
  assert.match(layout, /const canRecordCashForCurrent = Boolean\(canManageMemberships && canRecordMembershipCash/);
  assert.match(history, /<ClubMembershipManager/);
  assert.match(history, /canRecordCash=\{canRecordCashForCurrent\}/);
  assert.doesNotMatch(history, /ClubMembershipAccessStatus/);
  assert.doesNotMatch(layout, /Manage membership<\/strong>/);
});

test("member profile surfaces active-but-expired records without offering a duplicate assignment", () => {
  const layout = read("components/club-member-profile-layout.tsx");
  const linkedPage = read("app/club/members/[userId]/page.tsx");
  const customerPage = read("app/club/members/customer/[customerId]/page.tsx");
  assert.match(layout, /A membership is marked active but its end date has passed/);
  assert.match(layout, /customerId && canAssignMemberships && !hasExpiredActiveMembership/);
  assert.match(layout, /membershipDisplayLabel/);
  assert.match(layout, /product\.isLifetime/);
  assert.match(linkedPage, /selectMembershipForManagement/);
  assert.match(customerPage, /selectMembershipForManagement/);
  assert.match(linkedPage, /hasExpiredActiveMembership/);
  assert.match(customerPage, /hasExpiredActiveMembership/);
});

test("create-order action appears once beside Payments & Purchases, not in Current Membership", () => {
  const layout = read("components/club-member-profile-layout.tsx");
  const membership = layout.slice(layout.indexOf("CURRENT MEMBERSHIP"), layout.indexOf("Membership history"));
  const payments = layout.slice(layout.indexOf("Purchase history"));
  assert.doesNotMatch(membership, /Create order for this member/);
  assert.match(payments, /Purchase history[\s\S]*canManageOrders[\s\S]*Create order for this member/);
  assert.equal((layout.match(/Create order for this member/g) ?? []).length, 1);
});

test("member profile layout keeps mobile columns fluid without fixed minimum viewport widths", () => {
  const styles = read("components/club-member-profile-layout.module.css");
  assert.match(styles, /grid-template-columns: minmax\(0, 1fr\)/);
  assert.match(styles, /overflow-wrap: anywhere/);
  assert.doesNotMatch(styles, /min-width:\s*(?:320|375|390|430)px/);
});

test("linked and imported customer routes share the same member management presentation", () => {
  const member = read("app/club/members/[userId]/page.tsx");
  const customer = read("app/club/members/customer/[customerId]/page.tsx");
  const layout = read("components/club-member-profile-layout.tsx");
  assert.match(member, /<ClubMemberProfileLayout/);
  assert.match(customer, /<ClubMemberProfileLayout/);
  assert.match(customer, /accountManagement=\{accountManagement\}/);
  assert.match(customer, /club_list_customer_stripe_transactions/);
  assert.match(customer, /memberOrders=\{memberOrders\}/);
  assert.match(layout, /Create order for this member/);
  assert.match(layout, /Membership history/);
  assert.match(layout, /Account activity/);
});

test("member name is not repeated in the compact profile summary and shared contract facts are visible", () => {
  const layout = read("components/club-member-profile-layout.tsx");
  const summary = layout.slice(layout.indexOf('aria-label="Member summary"'), layout.indexOf('aria-label="Member profile sections"'));
  assert.doesNotMatch(summary, /profile\.customer\?\.displayName/);
  assert.match(layout, /shared_contract_terms\?\.amount_minor \?\? sharedContract\?\.billing_arrangement\?\.amount_minor/);
  assert.match(summary, /sharedAmountMinor == null \? "price not recorded"/);
  assert.match(layout, /sharedPaidThrough = sharedContract\?\.shared_contract_terms\?\.paid_through_date/);
  assert.match(summary, /person\.accountLinked \? "R12 linked"/);
  assert.match(summary, /person\.accessAllowed == null \? "Access unavailable"/);
});

test("profile reads avoid organisation-wide activation and load scoped management details for every membership", () => {
  const member = read("app/club/members/[userId]/page.tsx");
  const customer = read("app/club/members/customer/[customerId]/page.tsx");
  const context = read("lib/club-server-context.ts");
  for (const source of [member, customer]) {
    assert.doesNotMatch(source, /club_list_family_contracts_secure|club_get_member_activation_readiness|listCustomerChoices/);
    assert.match(source, /\["failed", "grace", "overdue", "retry_scheduled"\]/);
    assert.match(source, /Promise\.all\(\[/);
  }
  assert.match(member, /club_list_member_membership_management_details/);
  assert.match(context, /cachedClubCapability = cache\(/);
  assert.match(context, /hasCapability: \(capability: ClubCapability\)/);
});

test("profiles fail closed when access safety cannot load and distinguish unavailable from absent records", () => {
  const layout = read("components/club-member-profile-layout.tsx");
  const customer = read("app/club/members/customer/[customerId]/page.tsx");
  assert.match(customer, /!safetyResult\.error &&/);
  assert.match(layout, /Eligibility not verified/);
  assert.match(layout, /Emergency contact/);
  assert.match(layout, /Household and responsible payer details could not be loaded/);
  assert.match(layout, /Membership billing history could not be loaded/);
  assert.match(layout, /ClubMemberStaffNotes/);
  assert.match(layout, /staffNotes = \[\]/);
  assert.match(layout, /<ClubMemberStaffNotes/);
});

test("directory performance diagnostic is one read-only catalog and aggregate-statistics script", () => {
  const sql = read("supabase/deployment/2026-12-21-club-member-directory-performance-diagnostic-readonly.sql");
  assert.match(sql, /begin transaction read only/i);
  assert.match(sql, /pg_get_functiondef/);
  assert.match(sql, /pg_indexes/);
  assert.match(sql, /estimated_rows/);
  assert.match(sql, /r12_schema_migrations/);
  assert.match(sql, /rollback;/i);
  assert.doesNotMatch(sql, /\b(insert|update|delete|alter|create)\s+(into|table|index|function)/i);
});

test("unlinked customer order action can preselect an imported customer", () => {
  const orders = read("app/club/orders/page.tsx");
  assert.match(orders, /customer\?:string/);
  assert.match(orders, /params\?\.customer/);
  assert.match(orders, /customerId:customer\.id/);
});

test("overview presents one operational section and a single Shift Actions destination group", () => {
  const page = read("app/club/page.tsx");
  const sectionStart = page.indexOf('<section className={overviewStyles.desktopOverview}');
  const overview = page.slice(sectionStart);
  assert.equal((overview.match(/Shift actions/gi) ?? []).length, 1);
  assert.doesNotMatch(overview, /Quick access|Needs attention<\/h3>/);
  for (const action of ["My Shift", "Members", "Till", "Timetable", "Daily Checks"]) {
    assert.ok(overview.includes(`>${action} <span`), `missing ${action} shift action`);
  }
});
