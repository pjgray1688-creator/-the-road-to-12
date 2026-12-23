import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import test from "node:test";

const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8");
const migration = read("../supabase/migrations/2027-04-06-madhouse-production-reconciliation-profile-fixes.sql");
const webhook = read("../app/api/webhooks/stripe/route.ts");
const worker = read("../app/api/internal/stripe-legacy-payment-reconciliation/route.ts");

test("legacy PaymentIntent reconciliation requires Connect, exact customer and verified recurring membership evidence", () => {
  for (const check of ["club_madhouse_stripe_connect_application_verified", "club_provider_customer_identity_links",
    "imported_customer_id=linked_customer", "imported_membership_id", "product.billing='recurring'",
    "tx.amount_minor=coalesce(shared.agreed_amount_minor,product.price_minor)", "multiple_memberships_need_manager_match"]) {
    assert.ok(migration.includes(check), `missing payment safety check: ${check}`);
  }
});

test("PaymentIntent replay and existing R12 commerce are excluded from membership allocation", () => {
  assert.match(migration, /club_payment_attempts[\s\S]*club_membership_join_requests[\s\S]*club_stripe_commerce_events/);
  assert.match(migration, /club_membership_legacy_payment_allocations/);
  assert.match(webhook, /payment_intent\.succeeded[\s\S]*club_reconcile_stripe_legacy_payment_intent_v2/);
});

test("scheduled recovery is read-only at Stripe and replays from 1 December for both account scopes", () => {
  assert.match(worker, /madhouse_franchise/);
  assert.match(worker, /madhouse_products_services/);
  assert.match(worker, /2026-12-01T00:00:00Z/);
  assert.match(worker, /stripeMerchantRequest<Page>\(account, `\/payment_intents\?/);
  assert.match(worker, /club_reconcile_stripe_legacy_payment_intent_v2/);
  assert.match(worker, /verifyStripeMerchantAccount\(account\)/);
});

test("imported recurring memberships can qualify without fabricated legacy review rows", () => {
  assert.match(migration, /not exists\(select 1 from public\.club_legacy_membership_review review[\s\S]*where review\.organisation_id=ir\.organisation_id and review\.import_row_id=ir\.id\)/);
  assert.match(migration, /join public\.club_member_import_rows ir[\s\S]*ir\.imported_customer_id=linked_customer[\s\S]*club_is_verified_imported_stripe_membership_payment/);
  assert.match(migration, /legacy_billing_period_evidence_incomplete/);
  assert.match(migration, /billing_period_already_has_payment/);
});
