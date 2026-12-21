import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

test("personal email verification preserves tenant authorization and surfaces safe RPC failure classes", () => {
  const action = readFileSync("app/club/members/actions.ts", "utf8");
  const start = action.indexOf("export async function verifyMemberPersonalEmailAction");
  const end = action.indexOf("export async function endMembershipAction", start);
  const body = action.slice(start, end);
  assert.ok(start >= 0 && end > start);
  assert.match(body, /hasCapability\(context\.organisation\.id, user\.id, "members\.link_account"\)/);
  assert.match(body, /code === "42501"/);
  assert.match(body, /code === "23505"/);
  assert.match(body, /code === "22023"/);
  assert.match(body, /Email verification failed \(\$\{code\}\)/);
  assert.doesNotMatch(body, /Email verification could not be recorded\. Confirm the address matches/);
});
