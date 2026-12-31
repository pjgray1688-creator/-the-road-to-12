import assert from "node:assert/strict";
import test from "node:test";
import { completedMemberPurchases } from "../lib/member-shop-order-history";

test("Member purchase history includes confirmed purchases and omits unsuccessful or reversed orders", () => {
  const rows = [
    { status: "paid", id: "paid" }, { status: "fulfilled", id: "done" },
    { status: "pending_payment", id: "pending" }, { status: "cancelled", id: "cancelled" },
    { status: "refunded", id: "refunded" }, { status: "draft", id: "draft" },
  ] as const;
  assert.deepEqual(completedMemberPurchases([...rows]), [rows[0], rows[1]]);
});
