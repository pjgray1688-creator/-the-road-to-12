import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const migration = readFileSync("supabase/migrations/2027-03-07-stripe-identity-constraint-correction.sql", "utf8");
const postflight = readFileSync("supabase/verification/2027-03-07-stripe-identity-constraint-correction-postflight.sql", "utf8");
const ledger = readFileSync("supabase/deployment/2027-03-07-stripe-identity-constraint-correction-ledger-registration.sql", "utf8");
const identityMigration = readFileSync("supabase/migrations/2027-03-03-stripe-provider-financial-history.sql", "utf8");

test("Stripe identity correction verifies validated provider checks before dropping only obsolete GoCardless checks", () => {
  const preflight = migration.slice(migration.indexOf("do $preflight$"), migration.indexOf("alter table public.club_provider_customer_identity_links"));
  assert.match(preflight, /convalidated/);
  assert.match(preflight, /madhouse_franchise/);
  assert.match(preflight, /madhouse_products_services/);
  assert.match(preflight, /cus_/);
  assert.match(preflight, /CU/);
  assert.match(migration, /drop constraint if exists club_provider_customer_identi_provider_customer_reference_check/);
  assert.match(migration, /drop constraint if exists club_provider_customer_identity_link_provider_account_key_check/);
  assert.doesNotMatch(migration, /drop constraint if exists club_provider_customer_identity_links_provider_(?:account_key|customer_reference)_check/);
  assert.match(postflight, /convalidated/);
  assert.match(ledger, /e97130879236f6c54f8b1ee5f59694ccc02f36132a79d9dfa145c70a9e852c62/);
});

test("canonical identity validation supports both provider account and customer reference formats", () => {
  assert.match(identityMigration, /provider_type='gocardless' and provider_account_key in \('carlton','rotherham'\)/);
  assert.match(identityMigration, /provider_type='stripe' and provider_account_key in \('madhouse_franchise','madhouse_products_services'\)/);
  assert.ok(identityMigration.includes("'^CU[A-Za-z0-9_-]+$'"));
  assert.ok(identityMigration.includes("'^cus_[A-Za-z0-9]+$'"));
});
