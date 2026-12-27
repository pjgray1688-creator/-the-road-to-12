import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

test("Madhouse grace migration is scoped, guarded, and verifies seven calendar days for each supported channel", () => {
  const migration = readFileSync("supabase/migrations/2027-04-10-madhouse-seven-calendar-day-grace.sql", "utf8");
  assert.match(migration, /slug='madhouse-gym'/);
  assert.match(migration, /Installed grace function differs from the reviewed baseline/);
  assert.match(migration, /array\['recurring_card','direct_debit','cash'\]/);
  assert.match(migration, /baseline\+interval '7 days'/);
  assert.match(migration, /has_function_privilege\('anon'/);
  assert.doesNotMatch(migration, /insert into public\.club_membership_billing_obligations/i);
  assert.doesNotMatch(migration, /stripe|gocardless/i);
});
