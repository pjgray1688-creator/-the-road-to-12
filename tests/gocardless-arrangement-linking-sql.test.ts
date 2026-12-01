import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const sql = readFileSync("supabase/migrations/2026-12-03-gocardless-verified-arrangement-linking.sql", "utf8").toLowerCase();

test("verified GoCardless linking is server-only, owner/admin scoped and audited", () => {
  assert.match(sql, /auth\.role\(\)\s*<>\s*'service_role'/);
  assert.match(sql, /role in \('owner','gym_admin'\)/);
  assert.match(sql, /provider_customer_reference is distinct from p_provider_customer_reference/);
  assert.match(sql, /provider_subscription_reference is distinct from p_provider_mandate_reference/);
  assert.match(sql, /club_membership_holders/);
  assert.match(sql, /club_customers/);
  assert.match(sql, /insert into public\.club_audit_events/);
  assert.match(sql, /grant execute .* to service_role/);
  assert.match(sql, /revoke all .* from public,anon,authenticated/);
});

test("linking migration cannot create collection obligations or payments", () => {
  assert.doesNotMatch(sql, /insert into public\.club_membership_billing_obligations/);
  assert.doesNotMatch(sql, /insert into public\.club_membership_billing_payments/);
  assert.doesNotMatch(sql, /update public\.club_memberships/);
});
