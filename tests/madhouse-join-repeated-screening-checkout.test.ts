import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

test("checkout evidence accepts repeated completed screening submissions and selects the latest exact match", () => {
  const action = readFileSync("app/club/join/actions.ts", "utf8");
  const start = action.indexOf('const { data: healthRecord, error: healthError } = await admin.from("club_madhouse_health_screening_records")');
  const end = action.indexOf("if (healthError || !healthRecord)", start);
  assert.ok(start >= 0 && end > start, "checkout evidence query must be present");
  const query = action.slice(start, end);

  assert.match(query, /\.eq\("organisation_id", request\.organisation_id\)/);
  assert.match(query, /\.eq\("join_request_id", request\.id\)/);
  assert.match(query, /\.eq\("user_id", userId\)/);
  assert.match(query, /\.eq\("screening_version_id", currentScreening\.id\)/);
  assert.match(query, /\.eq\("declaration_version_id", currentScreening\.declarationId\)/);
  assert.match(query, /\.not\("completed_at", "is", null\)\s*\.order\("completed_at", \{ ascending: false \}\)\s*\.order\("id", \{ ascending: false \}\)\s*\.limit\(1\)\s*\.maybeSingle\(\)/);
});
