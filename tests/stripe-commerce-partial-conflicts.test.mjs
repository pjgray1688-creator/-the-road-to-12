import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const migration = readFileSync(
  "supabase/migrations/2027-02-17-stripe-commerce-partial-conflict-fix.sql",
  "utf8",
);
const confirmedLiveRepair = readFileSync(
  "supabase/migrations/2027-02-19-stripe-commerce-live-conflict-target-repair.sql",
  "utf8",
);
const commerce = readFileSync(
  "supabase/migrations/2027-01-12-two-stripe-merchant-isolation.sql",
  "utf8",
);
const finaliser = readFileSync(
  "supabase/migrations/2026-10-01-club-promotions-engine.sql",
  "utf8",
);
const supplier = readFileSync(
  "supabase/migrations/2026-11-04-madhouse-apparel-orders.sql",
  "utf8",
);
const indexes = readFileSync(
  "supabase/migrations/2026-09-27-club-payment-attempts-split-tender.sql",
  "utf8",
);
const stockIndexes = readFileSync(
  "supabase/migrations/2026-09-08-club-commerce-payments-inventory.sql",
  "utf8",
);

test("ordinary retail orders retain finalisation without requiring a service transaction", () => {
  assert.match(finaliser, /if\s+p\.service_id\s+is\s+not\s+null\s+then[\s\S]*?insert into public\.club_service_transactions/i);
  assert.match(migration, /ON CONFLICT \(commerce_order_item_id\) WHERE commerce_order_item_id IS NOT NULL DO NOTHING/i);
});

test("stock-tracked sales use the matching partial idempotency index predicate", () => {
  assert.match(stockIndexes, /create unique index club_stock_movements_idempotency_unique[\s\S]*?where idempotency_key is not null/i);
  assert.match(migration, /ON CONFLICT \(organisation_id,idempotency_key\) WHERE idempotency_key IS NOT NULL DO NOTHING/i);
  assert.match(migration, /expected finaliser conflict targets were not found/i);
  assert.match(migration, /indisunique[\s\S]*indisvalid[\s\S]*indnkeyatts[\s\S]*pg_get_expr/i);
  assert.match(migration, /club_stock_movements_idempotency_unique[\s\S]*organisation_id.*idempotency_key[\s\S]*idempotency_keyisnotnull/i);
});

test("service-linked sales use the matching partial service transaction index predicate", () => {
  assert.match(indexes, /create unique index if not exists club_service_transactions_order_item_uq[\s\S]*?where commerce_order_item_id is not null/i);
  assert.match(finaliser, /if\s+p\.service_id\s+is\s+not\s+null\s+then[\s\S]*?on conflict\s*\(commerce_order_item_id\)\s*do nothing/i);
  assert.match(migration, /ON CONFLICT \(commerce_order_item_id\) WHERE commerce_order_item_id IS NOT NULL DO NOTHING/i);
  assert.match(migration, /club_service_transactions_order_item_uq[\s\S]*commerce_order_item_idisnotnull/i);
});

test("supplier-linked orders use the partial order-item index in payment-trigger and finaliser retries", () => {
  assert.match(supplier, /on conflict \(order_item_id\) do nothing/i);
  assert.match(migration, /ON CONFLICT \(order_item_id\) WHERE order_item_id IS NOT NULL DO NOTHING/i);
  assert.match(migration, /club_create_supplier_demand_for_order\(uuid\)/);
  assert.match(migration, /club_supplier_demand_order_item_uq[\s\S]*order_item_idisnotnull/i);
});

test("duplicate Stripe delivery remains event-idempotent and payment capture remains retry-safe", () => {
  assert.match(commerce, /select \* into prior from public\.club_stripe_commerce_events where provider_event_key=p_event_id;[\s\S]*?if found then return jsonb_build_object\('duplicate',true\)/i);
  assert.match(commerce, /perform public\.club_capture_payment_attempt\(a\.id,p_payment_intent_id\)/i);
  assert.match(indexes, /if a\.status='paid' then return jsonb_build_object\('status','paid'/i);
  assert.match(finaliser, /'order-finalise:'\|\|i\.id::text/i);
  assert.match(migration, /after_fn\.proowner is distinct from before_fn\.proowner[\s\S]*after_fn\.prosecdef is distinct from before_fn\.prosecdef[\s\S]*after_fn\.proconfig is distinct from before_fn\.proconfig[\s\S]*after_fn\.proacl is distinct from before_fn\.proacl/i);
});

test("live repair asserts both confirmed stale targets and preserves the service-credit conflict target", () => {
  assert.match(confirmedLiveRepair, /club_finalize_paid_order\(uuid,uuid\)/);
  assert.match(confirmedLiveRepair, /club_create_supplier_demand_for_order\(uuid\)/);
  assert.match(confirmedLiveRepair, /ON CONFLICT \(commerce_order_item_id\) WHERE commerce_order_item_id IS NOT NULL DO NOTHING/i);
  assert.match(confirmedLiveRepair, /ON CONFLICT \(order_item_id\) WHERE order_item_id IS NOT NULL DO NOTHING/i);
  assert.match(confirmedLiveRepair, /stock movement target is not in the verified state/i);
  assert.match(confirmedLiveRepair, /club_service_credit_lots/i);
  assert.match(confirmedLiveRepair, /club_grant_purchased_service_package/i);
  assert.match(confirmedLiveRepair, /indpred is null/i);
  assert.match(confirmedLiveRepair, /finaliser security metadata changed/i);
  assert.match(confirmedLiveRepair, /supplier-demand security metadata changed/i);
});
