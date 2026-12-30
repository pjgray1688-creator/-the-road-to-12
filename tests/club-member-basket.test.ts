import assert from "node:assert/strict";
import test from "node:test";
import { adjustMemberBasketQuantity, memberBasketStorageKey, readMemberBasket, sanitiseMemberBasket } from "@/lib/club-member-basket";

test("basket intent is scoped and sanitised", () => { assert.equal(memberBasketStorageKey("org-a", "user-a"), "r12:member-basket:org-a:user-a"); assert.deepEqual(sanitiseMemberBasket({ good: 2, stale: 1, bad: 0 }, new Set(["good"])), { good: 2 }); });
test("basket rejects malformed quantities and keeps no price data", () => { assert.deepEqual(sanitiseMemberBasket({ item: 1.2, other: -1, ok: 3 }), { ok: 3 }); });
test("transformation basket caps at one, removes at zero, and refresh sanitisation preserves mixed product quantities", () => {
  const productIds = new Set(["transformation", "shirt", "pt"]);
  const maxima = new Map([["transformation", 1]]);
  const mixed = sanitiseMemberBasket({ transformation: 4, shirt: 2, pt: 3 }, productIds, maxima);
  assert.deepEqual(mixed, { transformation: 1, shirt: 2, pt: 3 });
  assert.deepEqual(adjustMemberBasketQuantity(mixed, "transformation", 1, 1), mixed);
  assert.deepEqual(adjustMemberBasketQuantity(mixed, "transformation", -1, 1), { shirt: 2, pt: 3 });
  assert.deepEqual(adjustMemberBasketQuantity(mixed, "shirt", -1), { transformation: 1, shirt: 1, pt: 3 });
  assert.deepEqual(adjustMemberBasketQuantity(mixed, "shirt", -2), { transformation: 1, pt: 3 });

  const persisted = new Map([["basket", JSON.stringify({ transformation: 9, shirt: 2 })]]);
  const storage = { getItem: (key: string) => persisted.get(key) ?? null } as Pick<Storage, "getItem">;
  assert.deepEqual(readMemberBasket(storage, "basket", productIds, maxima), { transformation: 1, shirt: 2 });
});
