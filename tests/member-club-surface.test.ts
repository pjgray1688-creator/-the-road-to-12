import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";

test("Account exposes My Club as the member umbrella", () => {
  const source = fs.readFileSync("app/account/page.tsx", "utf8");
  assert.match(source, /label="My Gym"/);
  assert.match(source, /href="\/member-hub"/);
});

test("member Club home keeps member-only surfaces and avoids operational records", () => {
  const source = fs.readFileSync("components/club-member-home.tsx", "utf8");
  assert.match(source, /MEMBERSHIP & ACCESS/);
  assert.match(source, /MADHOUSE BALANCE/);
  assert.match(source, /CLASSES/);
  assert.match(source, /ORDERS & RECEIPTS/);
  assert.doesNotMatch(source, /club-detail-row.*memberEmail|staff notes|service-role/i);
});

test("member class booking actions fail closed while existing booking management remains available", () => {
  const actions = fs.readFileSync("app/club/classes/member-actions.ts", "utf8");
  const component = fs.readFileSync("components/club-member-classes.tsx", "utf8");
  const gate = fs.readFileSync("lib/madhouse-class-booking-gate.ts", "utf8");
  assert.match(gate, /MADHOUSE_CUSTOMER_CLASS_BOOKING_ENABLED = false/);
  assert.match(actions, /if \(!MADHOUSE_CUSTOMER_CLASS_BOOKING_ENABLED\) return \{ ok: false, error: CLASS_BOOKING_COMING_SOON_MESSAGE \}/);
  assert.match(actions, /club_redeem_transformation_class_credit/);
  assert.match(actions, /club_redeem_reusable_class_credit/);
  assert.match(actions, /No booking was confirmed; no payment was recorded/);
  assert.doesNotMatch(actions, /createClassBooking/);
  assert.match(actions, /cancelClassBooking/);
  assert.match(gate, /Class booking coming soon\./);
  assert.doesNotMatch(component, /Use included weekly class|Use reusable class credit|Pay by card|Cash on arrival/);
  assert.match(component, /Cancel booking/);
  assert.doesNotMatch(component, /Stripe · £10|Cash · £10 due|£10 CASH DUE/);
  assert.match(component, /role="status"/);
});

test("member classes expose aggregate availability, not attendee identities", () => {
  const page = fs.readFileSync("app/club/classes/page.tsx", "utf8");
  assert.match(page, /getClassAvailability/);
  assert.doesNotMatch(page, /members=.*bookings|attendee|attendees/i);
});
