import test from "node:test";
import assert from "node:assert/strict";
import { broadcastDeliveryCounts, validDirectMessage } from "../lib/club-member-messaging-policy";

test("direct message boundaries match the database contract", () => {
  assert.equal(validDirectMessage("Hi!", "Hello"), true);
  assert.equal(validDirectMessage("  a  ", "Hello"), false);
  assert.equal(validDirectMessage("x".repeat(101), "Hello"), false);
  assert.equal(validDirectMessage("Title", "x".repeat(1501)), false);
});

test("broadcast channel counts keep email-only recipients explicit", () => {
  assert.deepEqual(broadcastDeliveryCounts([
    { customer_id: "a", user_id: "user-a" },
    { customer_id: "b", user_id: null },
    { customer_id: "c", user_id: "user-c" },
  ]), { total: 3, memberAppAndEmail: 2, emailOnly: 1 });
});
