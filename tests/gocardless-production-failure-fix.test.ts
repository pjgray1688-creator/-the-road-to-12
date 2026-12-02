import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const webhook = readFileSync("app/api/webhooks/gocardless/route.ts", "utf8");
const reconciliation = readFileSync("app/club/payments/gocardless-reconciliation/actions.ts", "utf8");
const migration = readFileSync("supabase/migrations/2027-02-22-gocardless-read-reconciliation-privileges.sql", "utf8");

test("webhook records signed observations but never reconciles synthetic dashboard payment IDs", () => {
  const observation = webhook.indexOf('admin.rpc("club_record_gocardless_account_event"');
  const syntheticGuard = webhook.indexOf("isSyntheticGoCardlessPaymentEvent(event)) continue");
  const paymentLookup = webhook.indexOf("payment_account_reference_lookup");
  const paymentMutation = webhook.indexOf('admin.rpc("club_reconcile_gocardless_collection_event"');
  assert.ok(syntheticGuard >= 0 && observation > syntheticGuard && paymentLookup > syntheticGuard && paymentMutation > paymentLookup);
  assert.match(webhook, /stage,\s*code: safeSqlState\(error\)/);
  assert.match(webhook, /resourceType: eventResourceType/);
  assert.match(webhook, /transportCode: safeTransportCode\(error\)/);
  assert.doesNotMatch(webhook, /console\.(?:error|warn)\([^\n]*(?:token|secret|authorization|payment\.reference)/i);
});

test("reconciliation identifies the failed local read and still reports independent provider GET results", () => {
  assert.match(reconciliation, /Promise\.all\(\[[\s\S]*Promise\.allSettled\(accounts\.map\(account => retrieveGoCardlessAccountResources\(account\)\)\)/);
  assert.match(reconciliation, /GoCardless reconciliation billing read failed/);
  assert.match(reconciliation, /stage, code: safeSqlState\(error\)/);
  assert.match(reconciliation, /accounts: accountStatuses/);
  assert.match(reconciliation, /GoCardless reconciliation member-choice read failed/);
  assert.match(reconciliation, /membershipChoicesAvailable,/);
  assert.match(reconciliation, /membershipChoicesUnavailableMessage/);
  assert.doesNotMatch(reconciliation, /membershipChoicesResult\.error\) return \{ ok: false/);
  assert.doesNotMatch(reconciliation, /console\.(?:error|warn)\([^\n]*error\.message/i);
  assert.match(readFileSync("components/gocardless-reconciliation-panel.tsx", "utf8"), /result\.membershipChoicesAvailable \? result\.importCandidates/);
  assert.match(readFileSync("components/gocardless-reconciliation-panel.tsx", "utf8"), /account\.resources \? `Customers/);
});

test("read grant is limited to service_role and the existing three billing reference tables", () => {
  assert.match(migration, /grant select on table[\s\S]*club_membership_billing_arrangements,[\s\S]*club_membership_billing_obligations,[\s\S]*club_membership_billing_payments[\s\S]*to service_role/i);
  assert.doesNotMatch(migration, /grant\s+(?:all|insert|update|delete|truncate)/i);
  assert.match(migration, /has_table_privilege\('service_role'[\s\S]*'SELECT'\)/i);
  assert.match(migration, /provider_payment_reference/);
});
