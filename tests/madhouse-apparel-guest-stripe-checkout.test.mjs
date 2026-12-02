import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const checkout = readFileSync("app/api/public/madhouse-apparel/checkout/route.ts", "utf8");
const merchantSql = readFileSync("supabase/migrations/2027-01-12-two-stripe-merchant-isolation.sql", "utf8");
const guestCheckoutSql = readFileSync("supabase/migrations/2026-11-05-madhouse-apparel-guest-checkout.sql", "utf8");
const apparelSql = readFileSync("supabase/migrations/2026-11-04-madhouse-apparel-orders.sql", "utf8");
const webhook = readFileSync("app/api/webhooks/stripe/products-services/route.ts", "utf8");
const apparelClassificationFix = readFileSync("supabase/migrations/2027-02-20-madhouse-apparel-paid-order-classification.sql", "utf8");
const apparelOutboxRetryMigration = readFileSync("supabase/migrations/2027-02-21-madhouse-apparel-email-outbox-retries.sql", "utf8");

test("guest Apparel checkout creates a payment-mode session without creating a Stripe Customer", () => {
  assert.doesNotMatch(checkout, /stripe_customer_creation|\/customers/);
  assert.match(checkout, /mode:"payment", customer_email:String\(customer\.email\)\.trim\(\)\.toLowerCase\(\), customer_creation:"if_required"/);
  assert.doesNotMatch(checkout, /customer_update\[/);
  assert.match(checkout, /"shipping_address_collection\[allowed_countries\]\[0\]":"GB"/);
  assert.match(checkout, /"payment_method_types\[0\]":"card"/);
  assert.match(checkout, /assertStripeLiveCheckoutEnabled\(merchant, config\.mode\)/);
  assert.match(checkout, /stripeMerchantForCategory\("other_product_or_service"\)/);
});

test("Checkout Session total is checked against the prepared R12 order before linking", () => {
  assert.match(checkout, /session\.amount_total!==prepared\.total_minor/);
  assert.match(checkout, /p_customer_id:stripeCustomerId/);
  assert.match(checkout, /typeof session\.customer === "string" \? session\.customer : session\.customer\?\.id \?\? null/);
});

test("session linking accepts a null customer and keeps the existing payment attempt/session references", () => {
  assert.match(merchantSql, /p_attempt_id uuid,p_account_id text,p_session_id text,p_customer_id text/);
  assert.match(merchantSql, /\(p_customer_id is not null and p_customer_id !~ '\^cus_'\)/);
  assert.match(merchantSql, /stripe_customer_id=coalesce\(stripe_customer_id,p_customer_id\)/);
  assert.match(merchantSql, /where id=p_attempt_id and status='pending' and stripe_merchant_entity='madhouse_products_services'/);
  assert.match(merchantSql, /stripe_checkout_session_id=coalesce\(stripe_checkout_session_id,p_session_id\)/);
});

test("payment webhook reconciliation remains tied to the attempt and deduplicated order lifecycle", () => {
  assert.match(webhook, /club_record_stripe_commerce_event/);
  assert.match(webhook, /club_mark_madhouse_apparel_paid/);
  assert.match(webhook, /p_attempt_id: attemptId/);
  assert.match(apparelSql, /where organisation_id=org and idempotency_key=p_idempotency_key/);
  assert.match(apparelSql, /on conflict\(order_id,event_key,recipient_email\) do nothing/);
  assert.match(guestCheckoutSql, /create or replace function public\.club_record_stripe_commerce_event/);
  assert.match(guestCheckoutSql, /p_status is distinct from 'paid' or p_payment_intent_id is null or p_amount_minor<>a\.external_amount_minor/);
  assert.doesNotMatch(guestCheckoutSql, /p_payment_intent_id is null or p_customer_id is null/);
  assert.match(guestCheckoutSql, /if found then return jsonb_build_object\('duplicate',true\)/);
  assert.match(guestCheckoutSql, /grant execute on function public\.club_record_stripe_commerce_event[\s\S]*to service_role/);
});

test("paid commerce orders without Apparel details are not classified as Apparel", () => {
  assert.match(apparelClassificationFix, /if not found then return null; end if;/i);
  assert.match(apparelClassificationFix, /corrected_count<>1/);
  assert.match(apparelClassificationFix, /regexp_replace\(definition[\s\S]*?public\\\.club_orders/);
  assert.match(apparelClassificationFix, /proowner[\s\S]*prosecdef[\s\S]*proconfig[\s\S]*proacl/);
  assert.match(webhook, /paidOrder[\s\S]*typeof paidOrder === "object"[\s\S]*typeof \(paidOrder as Record<string, unknown>\)\.order_id === "string"/);
});

test("payment commit and Apparel notification enqueue are independent and webhook retries can safely retry the outbox", () => {
  const reconciliation = webhook.indexOf("club_record_stripe_commerce_event");
  const apparelFinalise = webhook.indexOf("club_mark_madhouse_apparel_paid");
  const managerQueue = webhook.indexOf("club_queue_madhouse_apparel_order_alert");
  assert.ok(reconciliation >= 0 && apparelFinalise > reconciliation && managerQueue > apparelFinalise);
  assert.match(webhook, /Payment is recorded; the Apparel notification is awaiting retry\./);
  assert.match(webhook, /status:\s*500/);
  assert.match(webhook, /stripeEventId:\s*event\.id[\s\S]*paymentAttemptId:\s*attemptId[\s\S]*orderId:[\s\S]*stage:[\s\S]*errorCode:[\s\S]*notifyError\.code/);
  assert.doesNotMatch(webhook, /notifyError\.message|notifyError\.details|notifyError\.hint/);
  assert.match(apparelSql, /on conflict\(order_id,event_key,recipient_email\) do nothing/);
  assert.match(apparelSql, /if d\.fulfilment_status='payment_pending' then/);
  assert.match(webhook, /club_mark_madhouse_apparel_paid/);
  assert.doesNotMatch(webhook, /if\s*\(?.*duplicate.*\)?\s*return/i);
});

test("manager notifications use the durable outbox with bounded, scheduled retries", () => {
  const worker = readFileSync("app/api/internal/notification-worker/route.ts", "utf8");
  assert.match(apparelSql, /create table if not exists public\.club_madhouse_apparel_email_outbox/);
  assert.match(apparelSql, /grant all on public\.club_madhouse_apparel_order_details,[\s\S]*to service_role/);
  assert.match(apparelOutboxRetryMigration, /add column if not exists next_attempt_at timestamptz/i);
  assert.match(apparelOutboxRetryMigration, /add column if not exists last_error_code text/i);
  assert.match(worker, /\.in\("state", \["queued", "failed", "sending"\]\)/);
  assert.match(worker, /\.lt\("attempts", NOTIFICATION_MAX_ATTEMPTS\)/);
  assert.match(worker, /shouldRetry\(attempt, delivery\.retryable\)/);
  assert.match(worker, /retryDelaySeconds\(attempt\)/);
  assert.match(worker, /state\s*=\s*delivery\.ok\s*\?\s*"sent"\s*:[\s\S]*retry\s*\?\s*"queued"\s*:\s*"failed"/);
  assert.match(worker, /last_error_code:\s*delivery\.ok\s*\?\s*null\s*:\s*delivery\.code/);
});
