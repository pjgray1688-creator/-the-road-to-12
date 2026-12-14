import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const migration = readFileSync("supabase/migrations/2026-12-15-madhouse-finance-recognized-stripe-duplicates.sql", "utf8");
const page = readFileSync("app/club/payments/page.tsx", "utf8");
const manifest = readFileSync("supabase/deployment/2026-11-22-madhouse-launch-migrations.txt", "utf8");

test("only a recognized successful R12 receipt can suppress an imported Stripe payment", () => {
  assert.match(migration, /p\.method='card'/);
  assert.match(migration, /p\.status in \('paid','partially_refunded','refunded'\)/);
  assert.match(migration, /p\.stripe_merchant_entity=t\.provider_account_key/);
  assert.match(migration, /p\.currency=t\.currency/);
  assert.match(migration, /p\.amount_minor=coalesce\(t\.gross_minor,t\.amount_minor\)/);
  assert.match(migration, /p\.external_reference in \(t\.provider_transaction_reference,t\.payment_intent_reference,t\.charge_reference\)/);
  assert.match(migration, /club_provider_financial_event_has_r12_receipt\(e\.organisation_id,e\.id\) as source_duplicate/);
  assert.doesNotMatch(migration, /coalesce\(e\.r12_duplicate,false\) or e\.has_commerce_duplicate/);
});

test("an order-linked Stripe event without a matching paid R12 payment remains visible as an exception", () => {
  assert.match(migration, /when commerce_link\.order_id is not null then 'commerce_unmatched'/);
  assert.match(migration, /'commerce_unmatched'\) and not source_duplicate/);
  assert.match(page, /stripeCommerceUnmatchedMinor/);
  assert.match(page, /The order link alone does not suppress a successful receipt/);
  assert.match(page, /stripe receipts linked to R12 shop orders/i);
});

test("R12 commerce classification and merchant isolation remain sourced from the approved category model", () => {
  assert.match(migration, /when public\.club_provider_financial_event_has_r12_receipt\(t\.organisation_id,t\.id\) then 'commerce_duplicate'/);
  assert.match(migration, /when t\.provider_account_key='madhouse_franchise' then 'franchise_unclassified'/);
  assert.match(migration, /e\.merchant_entity=t\.provider_account_key/);
  assert.match(manifest, /2026-12-15-madhouse-finance-gocardless-charge-date-repair\.sql/);
  assert.match(manifest, /2026-12-15-madhouse-finance-recognized-stripe-duplicates\.sql/);
  assert.ok(manifest.indexOf("2026-12-15-madhouse-finance-gocardless-charge-date-repair.sql") < manifest.indexOf("2026-12-15-madhouse-finance-recognized-stripe-duplicates.sql"));
});

test("historical override writes are rejected for any separately recognized R12 receipt", () => {
  assert.match(migration, /not public\.club_provider_financial_event_has_r12_receipt\(organisation_id,id\) for update/);
  assert.match(migration, /alter function public\.club_list_stripe_finance_transactions/);
  assert.match(migration, /grant execute on function public\.club_list_stripe_finance_transactions[^;]+ to authenticated/);
  assert.match(migration, /v_report_normalized:=regexp_replace\(v_report,'\[\[:space:\]\]\+','','g'\)/);
  assert.match(migration, /coalesce\(e\.r12_duplicate,false\)or' in v_report_normalized\)>0/);
});

test("the incremental ledger registration contains only unapplied post-baseline Finance migrations and exact checksums", () => {
  const registration = readFileSync("supabase/deployment/2026-12-14-madhouse-finance-ui-ledger-registration.sql", "utf8");
  assert.match(registration, /supabase\/migrations\/2026-12-15-madhouse-finance-gocardless-charge-date-repair\.sql/);
  assert.match(registration, /e326538f87868125fa23a1d729341d10ed85bbf4c95db79a0bdeb04349ba05ed/);
  assert.match(registration, /supabase\/migrations\/2026-12-15-madhouse-finance-recognized-stripe-duplicates\.sql/);
  assert.match(registration, /89819533723304270b086c26e1a31bd8e8b00e08e5d6c9bb0ac92e541ea9c61d/);
  assert.match(registration, /on conflict\(migration_name\) do nothing/);
  assert.match(registration, /Finance migration ledger registration verification failed/);
  assert.match(registration, /regexp_replace\(gocardless_definition,'\[\[:space:\]\]\+','','g'\)/);
  assert.match(registration, /regexp_replace\(stripe_definition,'\[\[:space:\]\]\+','','g'\)/);
  assert.match(registration, /position\('coalesce\(e\.r12_duplicate,false\)or' in stripe_normalized\)>0/);
  assert.match(registration, /position\('p\.statusin\(''paid'',''partially_refunded'',''refunded''\)' in receipt_normalized\)=0/);
  assert.doesNotMatch(registration, /2026-12-14-madhouse-finance-classification-acceptance|2026-12-15-madhouse-finance-actual-transaction-dates/);
});
