import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import test from "node:test";

const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8");
const migration = read("../supabase/migrations/2027-04-05-madhouse-stripe-legacy-payment-intents.sql");
const webhook = read("../app/api/webhooks/stripe/route.ts");
const worker = read("../app/api/internal/stripe-legacy-payment-reconciliation/route.ts");

test("legacy PaymentIntent reconciliation requires Connect, exact customer and verified recurring membership evidence", () => {
  for (const check of ["p_connect_application_id", "p_application_fee_minor", "provider_customer_identity_links",
    "person_identity_state='verified'", "billing_evidence_state='verified'", "verified_recurring_amount_minor=p_amount_minor",
    "p.kind='membership'", "p.billing='recurring'", "multiple_memberships_need_manager_match"]) {
    assert.ok(migration.includes(check), `missing payment safety check: ${check}`);
  }
});

test("PaymentIntent replay and existing R12 commerce are excluded from membership allocation", () => {
  assert.match(migration, /club_payment_attempts[\s\S]*club_membership_join_requests[\s\S]*club_stripe_commerce_events/);
  assert.match(migration, /club_membership_legacy_payment_allocations/);
  assert.match(webhook, /payment_intent\.succeeded[\s\S]*club_reconcile_stripe_legacy_payment_intent/);
});

test("scheduled recovery is read-only at Stripe and replays from 1 December for both account scopes", () => {
  assert.match(worker, /madhouse_franchise/);
  assert.match(worker, /madhouse_products_services/);
  assert.match(worker, /2026-12-01T00:00:00Z/);
  assert.match(worker, /stripeMerchantRequest<Page>\(account, `\/payment_intents\?/);
  assert.match(worker, /club_reconcile_stripe_legacy_payment_intent/);
  assert.match(worker, /verifyStripeMerchantAccount\(account\)/);
});
