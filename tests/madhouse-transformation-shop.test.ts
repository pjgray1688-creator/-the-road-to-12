import { test } from "node:test";
import assert from "node:assert/strict";
import { effectiveMemberShopCategory, MEMBER_SHOP_CATEGORIES } from "../lib/club-product-taxonomy";

test("Madhouse programme product is discoverable in the dedicated Programmes filter", () => {
  assert.ok(MEMBER_SHOP_CATEGORIES.includes("Programmes"));
  assert.equal(effectiveMemberShopCategory({ name: "Madhouse 10 Week Transformation Programme", category: "Programmes" }), "Programmes");
});
