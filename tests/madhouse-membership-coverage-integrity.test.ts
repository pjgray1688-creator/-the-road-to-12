import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import assert from "node:assert/strict";

const migration = readFileSync(join(process.cwd(), "supabase/migrations/2027-03-29-production-madhouse-membership-coverage-integrity.sql"), "utf8");

test("settled Stripe and GoCardless obligations extend only their scheduled membership coverage", () => {
  assert.match(migration, /o\.provider_type not in \('stripe','gocardless'\)/);
  assert.match(migration, /o\.state not in \('paid','recovered'\)/);
  assert.match(migration, /paid_minor<o\.amount_minor/);
  assert.match(migration, /coalesce\(o\.coverage_end_at,public\.club_next_membership_billing_due\(o\.next_due_at,o\.frequency\)\)/);
  assert.match(migration, /after insert or update of state,coverage_start_at,coverage_end_at,provider_status/);
  assert.match(migration, /after insert on public\.club_membership_billing_payments/);
  assert.match(migration, /ends_at<period_end or status='expired'/);
  assert.match(migration, /status=case when status='expired' then 'active' else status end/);
  assert.match(migration, /p\.is_lifetime or p\.billing<>'recurring'/);
  assert.match(migration, /end_requested_at is null/);
});

test("coverage replay is monotonic and preserves holder and household projections", () => {
  assert.match(migration, /m\.ends_at>=period_end and m\.status<>'expired'/);
  assert.match(migration, /update public\.club_entitlement_grants set ends_at=new_end/);
  assert.match(migration, /update public\.club_membership_shared_contracts set paid_through_date=greatest/);
  assert.match(migration, /membership\.coverage_extended_from_settled_payment/);
});

test("provider reversals are period-scoped and legacy expiry correction remains intact", () => {
  assert.match(migration, /R12_EXPLICIT_LEGACY_EXPIRY_UPDATE_V1/);
  assert.match(migration, /new\.source='legacy_import'[\s\S]*new\.ends_at is distinct from old\.ends_at/);
  assert.match(migration, /pay\.provider_reference in \(new\.invoice_id,new\.charge_id\)/);
  assert.match(migration, /new\.amount_minor>=pay\.amount_minor/);
  assert.match(migration, /payment_refunded/);
  assert.match(migration, /payment_disputed/);
  assert.match(migration, /club_record_stripe_membership_obligation_reversal/);
  assert.match(migration, /prior\.event_type='payment_refunded'/);
  assert.match(migration, /p_amount_minor<paid_minor/);
  assert.match(readFileSync(join(process.cwd(), "app/api/webhooks/stripe/route.ts"), "utf8"), /club_record_stripe_membership_obligation_reversal/);
});
