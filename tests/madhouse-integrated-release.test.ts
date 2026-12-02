import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (path: string) => readFileSync(path, "utf8");
const hash = (path: string) => createHash("sha256").update(readFileSync(path)).digest("hex");

test("integrated release manifest contains only the ordered new migrations and exact checksums", () => {
  const files = [
    "supabase/migrations/2026-12-02-club-customer-orders-workflow.sql",
    "supabase/migrations/2026-12-02-gocardless-financial-import-read-grants.sql",
    "supabase/migrations/2027-03-03-stripe-provider-financial-history.sql",
    "supabase/migrations/2027-03-04-stripe-financial-history-deduplication-safety.sql",
  ];
  const manifest = read("supabase/deployment/2026-12-02-madhouse-integrated-release-migrations.txt")
    .split(/\r?\n/).filter(line => line && !line.startsWith("#"));
  assert.deepEqual(manifest, files);
  assert.equal(hash(files[0]), "4bea8a9e9bf832534bd9a2b3952ad858e578294748c971c3bad6735ec3454a89");
  assert.equal(hash(files[2]), "c3f91aa27203e075c7c65472faacb1b7cbdcadbf53bf597e2625aac000bd2139");
  const release = read("supabase/deployment/2026-12-02-madhouse-integrated-release-manifest.md");
  assert.match(release, /Do not replay the historical baseline list/);
  assert.match(release, /R12_MIGRATION_MANIFEST=supabase\/deployment\/2026-12-02-madhouse-integrated-release-migrations\.txt/);
});

test("GoCardless read migration grants only its three approved SELECT privileges", () => {
  const sql = read("supabase/migrations/2026-12-02-gocardless-financial-import-read-grants.sql");
  assert.deepEqual([...sql.matchAll(/grant\s+([^;]+);/gi)].map(match => match[1].replace(/\s+/g, " ").trim()), [
    "select on public.club_member_import_rows to service_role",
    "select on public.club_member_import_identities to service_role",
    "select on public.club_locations to service_role",
  ]);
  assert.match(read("supabase/deployment/2026-12-02-gocardless-financial-import-read-grants-postflight.sql"), /has_table_privilege\('service_role'/);
  assert.match(read("supabase/deployment/2026-12-02-gocardless-financial-import-read-grants-ledger-registration.sql"), /9eb233559cad73772c93829c100a8525d3657236dbb5729e0b1f87ca33895141/);
});

test("Stripe overlap detection requires completed evidence and retains uncovered refunds and disputes", () => {
  const sql = read("supabase/migrations/2027-03-04-stripe-financial-history-deduplication-safety.sql");
  const predecessor = read("supabase/migrations/2027-03-03-stripe-provider-financial-history.sql");
  const replacement = sql.match(/old_block:=\$old_block\$([\s\S]*?)\$old_block\$;/)?.[1];
  assert.ok(replacement && predecessor.includes(replacement), "the guarded replacement must match the required predecessor function exactly");
  assert.match(sql, /a\.status='paid'/);
  assert.match(sql, /j\.upfront_payment_state='confirmed' and not j\.stripe_initial_charge_reversed/);
  assert.match(sql, /e\.event_type='checkout_paid'/);
  assert.match(sql, /kind_value='refund'[\s\S]*e\.event_type='charge_refunded'[\s\S]*coalesce\(e\.refunded_minor,0\)>=amount_value/);
  assert.match(sql, /kind_value='dispute'[\s\S]*e\.event_type in \('dispute_opened','dispute_closed'\)/);
  assert.match(sql, /if kind_value='payment' then[\s\S]*r12_duplicate=true/);
});

test("Stripe history extension retains the existing GoCardless identity trigger and rows", () => {
  const sql = read("supabase/migrations/2027-03-03-stripe-provider-financial-history.sql");
  assert.match(sql, /provider_type in \('gocardless','stripe'\)/);
  assert.match(sql, /if new\.provider_type not in \('gocardless','stripe'\)/);
  assert.match(sql, /if gc_rows<>current_setting\('r12\.stripe_financial_history\.gc_rows'\)::bigint/);
  assert.match(sql, /or identity_rows<>current_setting\('r12\.stripe_financial_history\.gc_identity_rows'\)::bigint/);
  assert.match(sql, /revoke all on function public\.club_import_stripe_financial_batch[\s\S]*grant execute on function public\.club_import_stripe_financial_batch[\s\S]*to service_role/);
});
