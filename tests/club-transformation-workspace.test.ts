import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { resolveClubCapabilities } from "../lib/club-capabilities";
import { formatMadhouseIntakeName, summarizeMadhouseTransformation } from "../lib/madhouse-transformation-summary";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const nav = read("components/club-desktop-shell.tsx");
const page = read("app/club/programmes/transformation/page.tsx");
const workspace = read("components/club-transformation-enrolments.tsx");
const styles = read("components/club-transformation-enrolments.module.css");

test("Transformations is directly below PT Diary in the desktop and mobile Classes & PT submenu", () => {
  const submenu = nav.slice(nav.indexOf("const classesNavigation"), nav.indexOf("const staffOperationsNavigation"));
  assert.match(submenu, /label: "PT diary"[\s\S]*label: "Transformations"/);
  assert.match(submenu, /access\.programmes && selected\.organisation\.slug === "madhouse-gym"/);
  assert.match(nav, /if \(item\.label === "Classes & PT"\)[\s\S]*renderSubnav\(classesNavigation, \(\) => setMobileOpenPath\(null\)\)/);
  assert.match(nav, /const isGroupOpen = \(name: string, routeActive: boolean\) => routeActive \|\| expandedGroups\[name\] === true/);
  const mobile = nav.slice(nav.indexOf("const mobileNavigation"), nav.indexOf("const isGroupOpen"));
  assert.doesNotMatch(mobile, /label: "PT Diary"|label: "Cancellation & credit reports"/);
  const management = nav.slice(nav.indexOf("const managementGroups"), nav.indexOf("const managementLinks"));
  assert.doesNotMatch(management, /Transformation programme|Transformations/);
});

test("only existing programme-management permission exposes and protects the page", () => {
  for (const role of ["owner", "gym_admin"] as const) assert.equal(resolveClubCapabilities(role).includes("memberships.manage"), true);
  assert.match(page, /!context\?\.navigation\.programmes \|\| context\.organisation\.slug !== "madhouse-gym"/);
  assert.match(nav, /access\.programmes && selected\.organisation\.slug === "madhouse-gym"/);
});

test("workspace summary uses confirmed participant and pending request records, not fixed totals", () => {
  assert.equal(formatMadhouseIntakeName("madhouse-10-week-2027"), "January 2027");
  const summary = summarizeMadhouseTransformation(
    [{ payment_status: "paid", amount_minor: 32500 }, { payment_status: "awaiting_payment", amount_minor: 40000 }],
    [{ payment_status: "awaiting_paypal", amount_minor: 32500 }, { payment_status: "paid", amount_minor: 40000 }, { payment_status: "cancelled", amount_minor: 32500 }],
  );
  assert.deepEqual(summary, { confirmedParticipants: 1, awaitingPayment: 1, confirmedRevenueMinor: 32500, pendingRevenueMinor: 32500 });
  assert.match(workspace, /summarizeMadhouseTransformation\(rows, requests\)/);
  assert.match(page, /dataAvailable = !result\.error && !requestResult\.error && !ptRequestResult\.error/);
});

test("payment requests use a confirmation dialog and participants show only granted entitlements", () => {
  assert.match(workspace, /role="dialog" aria-modal="true"/);
  assert.match(workspace, /Genuine PayPal transaction reference/);
  assert.match(workspace, /I have verified this payment in PayPal/);
  assert.match(workspace, /router\.refresh\(\)/);
  assert.match(workspace, /sessions granted/);
  assert.match(workspace, /classes granted/);
  assert.doesNotMatch(workspace, /sessions used|remaining sessions|remaining credits/);
  assert.match(workspace, /Transformation PayPal requests/);
  assert.match(workspace, /PT package PayPal requests/);
});

test("workspace retains compact purple Club styling with responsive tables and cards", () => {
  assert.match(page, /<h2>January 2027<\/h2>/);
  assert.doesNotMatch(page, /Madhouse programme workspace/);
  assert.match(workspace, /formatMadhouseIntakeName\(row\.intake_code\)/);
  assert.match(page, /25 January – 4 April 2027/);
  assert.match(page, /Open PT Diary/);
  assert.match(page, /Open Class Timetable/);
  assert.match(styles, /grid-template-columns:repeat\(4,minmax\(0,1fr\)\)/);
  assert.match(styles, /min-height:94px/);
  assert.match(styles, /button\.confirmButton\{color:#fff\}/);
  assert.match(styles, /\.requestTable th:last-child,\.requestTable td:last-child\{position:sticky/);
  assert.match(styles, /\.table td code\{[^}]*word-break:normal/);
  assert.match(workspace, /open=\{ptRequests\.length > 0\}/);
  assert.match(styles, /@media\(max-width:560px\)/);
  assert.match(styles, /overflow:auto;[^}]*overscroll-behavior-inline:contain/);
  assert.match(styles, /#7440d5/);
});
