import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const action = readFileSync(new URL("../app/club/shop/actions.ts", import.meta.url), "utf8");
const migration = readFileSync(new URL("../supabase/migrations/2027-03-10-commerce-reporting-category-history-and-stripe-recovery.sql", import.meta.url), "utf8");
const ordersUi = readFileSync(new URL("../components/club-management-orders.tsx", import.meta.url), "utf8");

test("Stripe recovery requires the stored checkout session and authoritative succeeded PaymentIntent", () => {
  assert.match(action, /recoverStripeCommerceOrderAction/);
  assert.match(action, /stripe_checkout_session_id/);
  assert.match(action, /session\.status !== "complete" \|\| session\.payment_status !== "paid"/);
  assert.match(action, /intent\.status !== "succeeded"/);
  assert.match(action, /intent\.metadata\?\.payment_attempt_id/);
  assert.match(action, /club_recover_stripe_commerce_checkout/);
  assert.match(ordersUi, /Check stored Stripe payment/);
  assert.doesNotMatch(action.slice(action.indexOf("recoverStripeCommerceOrderAction")), /createStripeCommerceCheckoutSession/);
});

test("Stripe recovery is idempotent and delegates payment and fulfilment to the canonical transaction", () => {
  assert.match(migration, /r12_checkout_recovery:'\|\|p_session_id/);
  assert.match(migration, /club_record_stripe_commerce_event\(/);
  assert.match(migration, /club_audit_events/);
  assert.match(migration, /club_capture_payment_attempt/);
  assert.match(migration, /already_paid/);
  assert.match(migration, /payment_intent_reference=p_payment_intent_id and not r12_duplicate/);
  assert.match(migration, /provider_ledger_rows_marked_duplicate/);
  assert.match(migration, /club_associate_verified_member_order_customer/);
  assert.match(migration, /if matches=1 then new\.customer_id:=matched_customer/);
});
