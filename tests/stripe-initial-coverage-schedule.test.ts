import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const migration = readFileSync("supabase/migrations/2027-04-38-stripe-join-initial-coverage-schedule.sql", "utf8");
const finance = readFileSync("supabase/migrations/2027-03-24-production-madhouse-joining-stripe-finance.sql", "utf8");
const checkout = readFileSync("lib/stripe-join-provider.ts", "utf8");

test("introductory Stripe membership schedules use paid invoice coverage, not the payment timestamp", () => {
  assert.match(finance, /billing_reason='subscription_create'[\s\S]*coverage_start_at[\s\S]*paid_e\.period_end/);
  assert.match(migration, /set state=case when state in \('failed','grace','retry_scheduled','overdue'\) then 'recovered' else 'paid' end,[\s\S]*o\.last_payment_reference=coalesce\(paid_e\.invoice_id,paid_e\.payment_intent_id\)/);
  assert.match(migration, /initial_paid_through_at=greatest\(coalesce\(initial_paid_through_at,o\.coverage_end_at\),o\.coverage_end_at\)/);
  assert.match(migration, /coverage_paid_through_at=greatest\(coalesce\(coverage_paid_through_at,o\.coverage_end_at\),o\.coverage_end_at\)/);
  assert.match(migration, /next_due_at=greatest\(coalesce\(next_due_at,o\.coverage_end_at\),o\.coverage_end_at\)/);
  assert.match(migration, /provider_subscription_reference=r\.stripe_subscription_id/);
  assert.match(migration, /r\.stripe_current_period_end>v_start then r\.stripe_current_period_end else public\.club_membership_anniversary/);
});

test("schedule correction is idempotent and does not create or collect another payment", () => {
  assert.match(migration, /if position\(replacement in definition\)=0 then[\s\S]*position\(needle in definition\)=0/);
  assert.equal((migration.match(/update public\.club_membership_billing_arrangements/g) ?? []).length, 1);
  assert.doesNotMatch(migration, /checkout\/sessions|stripeMerchantRequest|create payment|initiate charge/i);
  assert.match(checkout, /Idempotency-Key.*r12-join-/);
});

test("Stripe keeps the configured first renewal timestamp as the subscription trial end", () => {
  assert.match(checkout, /subscription_data\[trial_end\]/);
  assert.match(checkout, /Date\.parse\(input\.recurringStartsAt!\)/);
});
