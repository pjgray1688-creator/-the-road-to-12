import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const migration = readFileSync("supabase/migrations/2027-03-08-member-stripe-payment-history.sql", "utf8");
const profile = readFileSync("components/club-member-profile-layout.tsx", "utf8");
const page = readFileSync("app/club/members/[userId]/page.tsx", "utf8");
const postflight = readFileSync("supabase/verification/2027-03-08-member-stripe-payment-history-postflight.sql", "utf8");

test("member Stripe history is organisation and customer scoped with staff capability checks", () => {
  assert.match(migration, /security definer set search_path=pg_catalog,public/);
  assert.match(migration, /payments\.take/);
  assert.match(migration, /finance\.view/);
  assert.match(migration, /t\.organisation_id=p_organisation_id and t\.customer_id=p_customer_id and t\.provider_type='stripe'/);
  assert.match(migration, /not t\.r12_duplicate/);
  assert.match(migration, /revoke all on function .* from public,anon,authenticated/);
  assert.match(migration, /grant execute .* to authenticated/);
  assert.match(page, /canViewPaymentHistory/);
});

test("account activity distinguishes merchant, date, amount, state, refund and unknown event classifications", () => {
  assert.match(profile, /Stripe payment history/);
  assert.match(profile, /event_kind \? membershipLabel\(row\.event_kind\) : "Payment · type not classified"/);
  assert.match(profile, /Madhouse Franchise/);
  assert.match(profile, /Madhouse Products and Services/);
  assert.match(profile, /provider_created_at/);
  assert.match(profile, /timeZone: "Europe\/London"/);
  assert.match(profile, /membershipLabel\(row\.provider_status\)/);
  assert.match(profile, /money\(row\.amount_minor, row\.currency\)/);
  assert.match(profile, /does not authorize recurring payments/);
  assert.match(profile, /GoCardless payment history/);
  assert.match(postflight, /not t\.r12_duplicate/);
  assert.doesNotMatch(migration, /charge_date\s*=.*amount_minor|amount_minor\s*=.*charge_date/i);
});
