import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const action = readFileSync("app/club/payments/stripe-reconciliation/actions.ts", "utf8");
const panel = readFileSync("components/stripe-membership-reconciliation-panel.tsx", "utf8");
const page = readFileSync("app/club/payments/stripe-reconciliation/page.tsx", "utf8");

test("Stripe membership read requires authorised Madhouse management and exact provider references", () => {
  assert.match(action, /\["owner", "gym_admin"\]\.includes\(context\.role\)/);
  assert.match(action, /organisationId !== MADHOUSE_ORGANISATION_ID/);
  assert.match(action, /provider_subscription_reference === row\.id/);
  assert.match(action, /provider_customer_reference === customerId/);
  assert.match(action, /localMatchState: exact\.length === 1 \? "matched"/);
  assert.match(action, /changesMade: false/);
  assert.doesNotMatch(action, /customer_email|customer\.email|\.insert\(|\.update\(|\.upsert\(/);
});

test("Stripe reconciliation presents incomplete provider reads and exposes only sanitized customer counts", () => {
  assert.match(action, /records: value\.data\.length/);
  assert.match(action, /snapshotReadEvidence\(snapshot\)/);
  assert.doesNotMatch(action, /customers:\s*snapshot\.customers/);
  assert.match(panel, /result\.reads\.complete/);
  assert.match(panel, /localMatchState/);
  assert.match(page, /owner.*gym_admin/);
});
