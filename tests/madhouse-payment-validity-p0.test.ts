import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import assert from "node:assert/strict";

const read = (path: string) => readFileSync(join(process.cwd(), path), "utf8");
const replay = read("supabase/migrations/2027-03-30-production-madhouse-settled-payment-coverage-replay.sql");
const coverage = read("supabase/migrations/2027-03-29-production-madhouse-membership-coverage-integrity.sql");
const stripeWebhook = read("app/api/webhooks/stripe/route.ts");
const auditSchema = read("supabase/migrations/2026-09-13-club-staff-capabilities-audit.sql");

test("settled payment replay is exact-membership, full-payment, period, and tenant guarded", () => {
  assert.match(replay, /o\.state not in \('paid','recovered'\)/);
  assert.match(replay, /payment_total<o\.amount_minor/);
  assert.match(replay, /a\.membership_id<>o\.membership_id or a\.provider_type<>o\.provider_type/);
  assert.match(replay, /period_end<=coalesce\(o\.coverage_start_at,o\.next_due_at\)/);
  assert.match(replay, /o\.organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid/);
  assert.match(replay, /join public\.club_membership_billing_arrangements a[\s\S]*a\.provider_type=o\.provider_type/);
  assert.match(replay, /m\.ended_at is null and m\.end_requested_at is null/);
  assert.match(replay, /product_row\.is_lifetime or product_row\.billing<>'recurring'/);
});

test("coverage is monotonic, updates covered grants, and does not reopen expired historical periods", () => {
  assert.match(replay, /greatest\(coalesce\(m\.ends_at,m\.starts_at\),period_end\)/);
  assert.match(replay, /status='expired' and period_end>now\(\)/);
  assert.match(replay, /update public\.club_entitlement_grants[\s\S]*where membership_id=m\.id and organisation_id=m\.organisation_id/);
  assert.match(replay, /update public\.club_membership_shared_contracts[\s\S]*greatest\(coalesce\(paid_through_date,paid_through\),paid_through\)/);
  assert.match(replay, /club_membership_coverage_reconciliation_events/);
  assert.match(replay, /unique\(organisation_id,provider_event_key\)/);
});

test("future provider settlement triggers and failure/reversal safeguards remain in force", () => {
  assert.match(coverage, /after insert or update of state,coverage_start_at,coverage_end_at,provider_status/);
  assert.match(coverage, /after insert on public\.club_membership_billing_payments/);
  assert.match(coverage, /payment_refunded/);
  assert.match(coverage, /payment_disputed/);
  assert.match(coverage, /p_amount_minor<paid_minor/);
  assert.match(stripeWebhook, /club_record_stripe_membership_obligation_reversal/);
  assert.match(stripeWebhook, /club_record_stripe_membership_event_for_account/);
  assert.match(read("supabase/migrations/2027-02-27-gocardless-paid-out-settlement-semantics.sql"), /p_provider_status='paid_out'/);
});

test("the prior actorless Club audit write is replaced with provider-keyed settlement evidence", () => {
  assert.match(auditSchema, /actor_user_id uuid not null/);
  assert.match(coverage, /insert into public\.club_audit_events\(organisation_id,action,target_type,target_id,reason,metadata\)/);
  assert.match(replay, /club_membership_coverage_reconciliation_events/);
  assert.doesNotMatch(replay, /insert into public\.club_audit_events/);
});

test("backfill replays only settled, payment-backed exact obligations and never manages collections", () => {
  assert.match(replay, /and o\.state in \('paid','recovered'\)/);
  assert.match(replay, /exists\(select 1 from public\.club_membership_billing_payments/);
  assert.match(replay, /club_apply_paid_membership_obligation_coverage\(item\.id\)/);
  assert.doesNotMatch(replay, /update public\.club_membership_billing_arrangements/i);
  assert.doesNotMatch(replay, /club_begin_|club_start_.*collection|payment_method.*charge/i);
});
