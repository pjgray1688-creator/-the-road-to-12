import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const gate = readFileSync("lib/madhouse-class-booking-gate.ts", "utf8");
const memberAction = readFileSync("app/club/classes/member-actions.ts", "utf8");
const memberClasses = readFileSync("components/club-member-classes.tsx", "utf8");
const memberRoute = readFileSync("app/member-hub/classes/page.tsx", "utf8");
const clubRoute = readFileSync("app/club/classes/page.tsx", "utf8");
const migration = readFileSync("supabase/migrations/2026-12-20-madhouse-class-booking-launch-gate.sql", "utf8");

test("class timetable details remain available on member and Club routes", () => {
  for (const source of [memberRoute, clubRoute]) {
    assert.match(source, /ClubMemberClasses/);
    assert.match(source, /listClassSessions|listClassSessions\(/);
  }
  assert.match(`${memberRoute}\n${clubRoute}`, /instructorName|resolveInstructorName/);
  assert.match(memberClasses, /selectedSession\.instructorName/);
  assert.match(memberClasses, /infoFor\(selectedSession\)\.location/);
  assert.match(memberClasses, /sessionTime\(selectedSession\.startsAt\)/);
});

test("new customer bookings are gated in the UI, server action, and database insert path", () => {
  assert.match(gate, /MADHOUSE_CUSTOMER_CLASS_BOOKING_ENABLED = false/);
  assert.match(gate, /Class booking coming soon\./);
  assert.doesNotMatch(memberClasses, /Pay by card|Cash on arrival|Use included weekly class|Use reusable class credit/);
  assert.match(memberAction, /if \(!MADHOUSE_CUSTOMER_CLASS_BOOKING_ENABLED\) return/);
  assert.match(migration, /values\('fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid,false\)/);
  assert.match(migration, /before insert on public\.club_class_bookings/i);
  assert.match(migration, /raise exception 'Class booking coming soon\.'/);
  assert.match(migration, /revoke all on public\.club_customer_class_booking_controls from public, anon, authenticated/i);
  assert.match(migration, /has_table_privilege\('authenticated','public\.club_customer_class_booking_controls','update'\)/);
});

test("existing class booking cancellation and Stripe completion paths remain intact", () => {
  assert.match(memberClasses, /Cancel booking/);
  assert.match(memberAction, /export async function cancelMemberClassAction/);
  assert.doesNotMatch(memberAction.slice(memberAction.indexOf("export async function cancelMemberClassAction")), /MADHOUSE_CUSTOMER_CLASS_BOOKING_ENABLED/);
  assert.match(readFileSync("app/api/webhooks/stripe/classes/route.ts", "utf8"), /club_record_class_stripe_event/);
  assert.doesNotMatch(migration, /update public\.club_class_bookings|delete from public\.club_class_bookings/);
  assert.doesNotMatch(migration, /stripe|payment_intent/i);
});

test("other organisation feature rows default to the current enabled behaviour", () => {
  assert.match(migration, /customer_booking_enabled boolean not null default true/);
  assert.match(migration, /values\('fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid,false\)/);
  assert.match(migration, /\),true\)/);
});
