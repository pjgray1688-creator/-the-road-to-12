import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const canonical = readFileSync("supabase/migrations/2026-11-05-member-shop-card-order-ownership.sql", "utf8");
const split = readFileSync("supabase/migrations/2026-12-15-madhouse-balance-card-split.sql", "utf8");
const correction = readFileSync("supabase/migrations/2026-12-20-club-commerce-split-member-order-ownership.sql", "utf8");

test("split checkout carries forward canonical staff-member ownership and channel/location checks", () => {
  assert.match(canonical, /o\.user_id is null[\s\S]*o\.channel='member_app'[\s\S]*o\.created_by=auth\.uid\(\)/);
  assert.match(correction, /created_by=auth\.uid\(\) and channel='member_app'[\s\S]*location_id is not distinct from p_location_id and status='pending_payment'/);
  assert.ok(correction.includes("v_order_guard_new text := $patch$not found or o.organisation_id is distinct from p_organisation_id"));
  assert.ok(correction.includes("o\\.channel<>''member_app''"));
  assert.ok(correction.includes("o\\.location_id is distinct from p_location_id"));
  assert.match(correction, /v_order_guard_old[\s\S]*if v_count=2/);
  assert.match(correction, /id=prior\.order_id/);
  assert.match(correction, /id=\(order_result->''order''->>''id''\)::uuid/);
});

test("ownership repair does not weaken canonical subtotal, discounts, Balance or user binding", () => {
  for (const fragment of [
    "o.subtotal_minor<>expected",
    "o.total_minor<>o.subtotal_minor-o.discount_minor",
    "o.discount_minor<0",
    "o.discount_minor>o.subtotal_minor",
    "p_balance_amount_minor>=o.total_minor",
    "o.user_id is distinct from auth.uid()",
    "o.created_by=auth.uid()",
    "o.status=''pending_payment''",
  ]) assert.ok(correction.includes(fragment), fragment);
  assert.match(split, /o\.discount_minor<>0 or o\.total_minor<>expected/);
  assert.doesNotMatch(correction, /grant execute on function/);
});

test("only an unowned pending member_app order made by the current actor can be linked", () => {
  assert.equal(correction.split("if found and o.user_id is null and o.organisation_id=p_organisation_id").length - 1, 2);
  assert.match(correction, /if found and o\.user_id is null and o\.organisation_id=p_organisation_id/);
  assert.match(correction, /where id=o\.id and organisation_id=p_organisation_id and user_id is null/);
  assert.match(correction, /and created_by=auth\.uid\(\) and channel='member_app'/);
});
