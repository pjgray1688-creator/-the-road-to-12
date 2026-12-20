import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const migration = readFileSync("supabase/migrations/2026-12-20-club-commerce-dynamic-stripe-split.sql", "utf8");
const memberBase = readFileSync("supabase/migrations/2026-12-15-madhouse-balance-card-split.sql", "utf8");
const staffBase = readFileSync("supabase/migrations/2026-12-16-madhouse-repeat-passes-and-card-balance.sql", "utf8");
const action = readFileSync("app/club/shop/actions.ts", "utf8");

test("the forward migration accepts the authoritative Products & Services route without per-product Stripe IDs", () => {
  for (const base of [memberBase, staffBase]) {
    assert.match(base, /stripe_product_id\s+is\s+not\s+null/);
    assert.match(base, /stripe_price_id\s+is\s+not\s+null/);
  }
  assert.match(migration, /regexp_replace\(v_fn,v_route_old,v_route_new,'g'\)/);
  assert.match(migration, /v_route_new text := 'p\.stripe_merchant_entity=''madhouse_products_services'' and ''online''=any\(p\.sales_channels\)'/);
  assert.match(migration, /if v_count<>1 then raise exception 'Member split Stripe route does not match the reviewed function'/);
  assert.match(migration, /if v_count<>1 then raise exception 'Staff split Stripe route does not match the reviewed function'/);
  assert.match(migration, /v_route_old text := 'p\\\.stripe_merchant_entity[\s\S]*madhouse_products_and_services/);
  assert.match(migration, /madhouse_products_services/);
  assert.doesNotMatch(migration, /v_route_new text := 'p\.stripe_merchant_entity=''madhouse_products_and_services''/);
  assert.match(migration, /club_begin_stripe_commerce_split_attempt\(uuid,uuid,jsonb,integer,text\)/);
  assert.match(migration, /club_begin_staff_stripe_commerce_split_attempt\(uuid,uuid,uuid,jsonb,integer,text\)/);
});

test("member and staff split totals accept canonical promotions and charge the post-discount amount", () => {
  assert.match(migration, /o\.subtotal_minor<>expected or o\.discount_minor<0 or o\.discount_minor>o\.subtotal_minor or o\.total_minor<>o\.subtotal_minor-o\.discount_minor or o\.total_minor<=0/);
  assert.match(migration, /v_order\.subtotal_minor<>v_total or v_order\.discount_minor<0 or v_order\.discount_minor>v_order\.subtotal_minor or v_order\.total_minor<>v_order\.subtotal_minor-v_order\.discount_minor or v_order\.total_minor<=0/);
  assert.match(migration, /v_attempt_new text := 'values\(p_organisation_id,v_order\.id,v_customer\.user_id,''pending'',''card'',v_order\.total_minor,p_balance_minor,v_order\.total_minor-p_balance_minor/);
  assert.match(migration, /p_balance_minor>=v_order\.total_minor/);
  assert.match(migration, /p_balance_amount_minor>=o\.total_minor/);
});

test("the forward correction retains identity, staff capability, stock, merchant and retry safeguards", () => {
  for (const fragment of [
    "acceptance_test",
    "club_capability_allowed",
    "club_location_authorized",
    "club_create_commerce_order",
    "club_reserve_order_stock",
    "idempotency_key=btrim(p_idempotency_key)||'':stripe'' for update",
    "idempotency_key=btrim(p_idempotency_key) for update",
    "madhouse_products_services",
  ]) assert.ok(migration.includes(fragment), fragment);
  assert.match(memberBase, /club_create_payment_attempt\(p_organisation_id,o\.id,p_balance_amount_minor,'card',o\.total_minor-p_balance_amount_minor/);
  assert.match(staffBase, /insert into public\.club_balance_holds/);
  assert.match(staffBase, /from public\.club_balance_accounts/);
  assert.match(migration, /revoke all on function public\.club_begin_stripe_commerce_split_attempt[^;]+from public,anon/);
  assert.match(migration, /grant execute on function public\.club_begin_stripe_commerce_split_attempt[^;]+to authenticated/);
  assert.match(migration, /revoke all on function public\.club_begin_staff_stripe_commerce_split_attempt[^;]+from public,anon/);
  assert.match(migration, /grant execute on function public\.club_begin_staff_stripe_commerce_split_attempt[^;]+to authenticated/);
  assert.doesNotMatch(migration, /create table|insert into public\.club_commerce_products|update public\.club_commerce_products/i);
  assert.doesNotMatch(migration, /club_record_stripe_commerce_event/);
});

test("staff action passes absent Stripe catalogue IDs as absent values for dynamic price_data", () => {
  assert.match(action, /typeof line\.stripe_product_id==="string"\?\{stripeProductId:line\.stripe_product_id\}:\{\}/);
  assert.match(action, /typeof line\.stripe_price_id==="string"\?\{stripePriceId:line\.stripe_price_id\}:\{\}/);
  assert.doesNotMatch(action, /stripeProductId:String\(line\.stripe_product_id\)/);
  assert.doesNotMatch(action, /stripePriceId:String\(line\.stripe_price_id\)/);
});
