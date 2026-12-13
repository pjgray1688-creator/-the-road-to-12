import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

const migrationPath = "supabase/migrations/2027-03-28-production-madhouse-annual-terms-integrity.sql";
const transactionPath = "supabase/deployment/2027-03-28-production-madhouse-annual-terms-integrity-transaction.sql";
const manifestPath = "supabase/deployment/2026-12-13-consolidated-production-release-manifest.md";
const ledgerPath = "supabase/deployment/2026-12-13-consolidated-production-migration-ledger-readonly.sql";
const migration = readFileSync(migrationPath, "utf8");
const transaction = readFileSync(transactionPath, "utf8");
const manifest = readFileSync(manifestPath, "utf8");
const ledger = readFileSync(ledgerPath, "utf8");
const checksum = createHash("sha256").update(migration).digest("hex");
const productionPaymentMethod = "v_method:=casewhenv_checkout=''free''then''none''whenv_slug=''madhouse-gym''then''card''whenv_checkout=''monthly_recurring''then''card_and_direct_debit''elsecoalesce(nullif(p_payment_method,''''),''card'')end";

test("March 28 forward migration is a guarded no-op for already-correct Production functions", () => {
  assert.match(migration, /terms_accepted_at,checkout_kind,joining_fee_minor/);
  assert.match(migration, /now\(\),v_checkout,v_joining_fee/);
  assert.match(migration, /terms_accepted_at=coalesce\(terms_accepted_at,now\(\)\)/);
  assert.ok(migration.includes(productionPaymentMethod));
  assert.doesNotMatch(migration, /monthly_recurring''andv_slug=''madhouse-gym''then''card/);
  assert.match(migration, /monthly_recurring.*madhouse-gym.*stripe.*monthly_recurring.*gocardless/);
  assert.match(migration, /Yearly Madhouse checkout must not include a joining fee/i);
  assert.match(migration, /Existing yearly joining attempt requires review of its saved fee before checkout/i);
  assert.doesNotMatch(migration, /Joining fee changed after Stripe checkout began/i);
  assert.doesNotMatch(migration, /create\s+(or\s+replace\s+)?function|create\s+trigger|drop\s+trigger/i);
  assert.doesNotMatch(migration, /^\s*(update|insert|delete|alter|grant|revoke)\b/im);
});

test("March 28 verification covers both Stripe audit origins without altering historical workflow migrations", () => {
  for (const evidence of ["flow.created_by", "actor_role", "event_origin", "initiated_by"]) {
    assert.ok(migration.includes(evidence), `expected audit verification for ${evidence}`);
  }
  assert.equal(createHash("sha256").update(readFileSync("supabase/migrations/2027-03-24-production-madhouse-joining-stripe-finance.sql")).digest("hex"),
    "770e39329cb104493a26de0929e6bc4c044e20dbcbacbf6e16b776e5001639d0");
  assert.equal(createHash("sha256").update(readFileSync("supabase/migrations/2027-03-26-production-existing-member-stripe-payment-management.sql")).digest("hex"),
    "c685e2fe260a0b61192a3944760d233959560cf058747a13a36522dd3679d4fa");
});

test("registration transaction is idempotent, checksum-safe and matches both consolidated manifests", () => {
  assert.ok(transaction.includes(`'${checksum}'`));
  assert.match(transaction, /if prior is not null and prior is distinct from '[0-9a-f]{64}' then/);
  assert.match(transaction, /on conflict\(migration_name\) do nothing/);
  assert.match(transaction, /March 24 registered migration checksum mismatch/);
  assert.match(transaction, /March 26 registered migration checksum mismatch/);
  assert.match(transaction, /March 28 migration name is already registered with a different checksum/);
  assert.ok(manifest.includes(`${migrationPath}','${checksum}','GATED_JOINING'`));
  assert.ok(ledger.includes(`${migrationPath}','${checksum}','GATED_JOINING'`));
});
