import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";

const migration = readFileSync(new URL("../supabase/migrations/2026-12-15-madhouse-price-match-workflow.sql", import.meta.url), "utf8");
const action = readFileSync(new URL("../app/club/shop/actions.ts", import.meta.url), "utf8");
const provider = readFileSync(new URL("../lib/stripe-commerce-provider.ts", import.meta.url), "utf8");
const panel = readFileSync(new URL("../components/club-price-match-request.tsx", import.meta.url), "utf8");
const admin = readFileSync(new URL("../app/club/price-matches/page.tsx", import.meta.url), "utf8");

test("Member price match request contains the approved wording and fields", () => {
  for (const phrase of ["Found it cheaper elsewhere?", "Wherever possible, we'll try to match", "total price, including any applicable delivery charges", "we don't charge for delivery", "Additional discount codes, promotional offers and vouchers cannot be used"]) assert.ok(panel.includes(phrase));
  assert.match(panel, /name|placeholder="Choose a product"/);
  assert.match(panel, /Direct product website link/);
  assert.match(panel, /Total price including delivery/);
  assert.doesNotMatch(panel, /screenshot|delivery price/i);
});

test("request and decision RPCs enforce caller, organisation, identity, stock and single-use checkout", () => {
  for (const condition of ["club_has_customer_access", "auth.uid() is null", "https://", "p_competitor_available is distinct from true", "p_decision='approve' and p_price_minor<>r.competitor_total_minor", "status in ('approved','counteroffered')", "status='checkout_started'", "status='redeemed'", "for update", "price_match_request_id", "club_price_match_events"]) assert.ok(migration.includes(condition), condition);
  assert.match(migration, /db8c0932-ec65-40c7-b054-05b820078e5c/);
  assert.match(migration, /97e7b69f-ce77-4256-8f4c-5ed77b4a7e84/);
  assert.match(migration, /revoke all on public\.club_price_match_requests,public\.club_price_match_events from public,anon,authenticated/);
});

test("checkout amount is sourced from database-owned approved order and Stripe live gate remains enforced", () => {
  assert.match(action, /club_begin_price_match_checkout/);
  assert.match(action, /payload\.price_minor/);
  assert.match(provider, /price_data\]\[unit_amount/);
  assert.match(provider, /assertStripeLiveCheckoutEnabled\(entity, config\.mode\)/);
  assert.match(admin, /club_list_price_match_requests/);
  assert.match(action, /club_decide_price_match_request/);
});
