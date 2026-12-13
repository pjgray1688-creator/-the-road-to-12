import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const migration = (name: string) => readFileSync(`supabase/migrations/${name}`, "utf8");

test("Production joining successor defines Stripe routing and final finance/replay behavior directly", () => {
  const sql = migration("2027-03-24-production-madhouse-joining-stripe-finance.sql");
  assert.match(sql, /v_method:=case when v_checkout='free' then 'none' when v_checkout='monthly_recurring' then 'card'/);
  assert.match(sql, /recurring_provider=case when v_checkout='monthly_recurring' then 'stripe' end/);
  assert.match(sql, /create or replace function public\.club_activate_verified_stripe_join/);
  assert.match(sql, /update public\.club_entitlement_grants g set scope=x\.scope/);
  assert.match(sql, /create or replace function public\.club_record_stripe_join_financial_event/);
  assert.match(sql, /source_event_added and auth\.uid\(\) is not null/);
  assert.match(sql, /actor_user_id,action,target_type,target_id,metadata/);
  assert.match(sql, /last_payment_reference=coalesce\(paid_e\.invoice_id,paid_e\.payment_intent_id\)/);
  assert.match(sql, /paid_e\.period_end>coalesce\(paid_e\.period_start,paid_e\.provider_occurred_at\)/);
  assert.doesNotMatch(sql, /fn:=pg_get_functiondef\('public\.club_record_stripe_join_financial_event/);
  assert.doesNotMatch(sql, /delete\s+from\s+public\.club_membership_billing_obligations/i);
  assert.match(sql, /grant execute on function public\.club_record_stripe_join_financial_event\(uuid,text,text,text\) to service_role/);
  assert.match(sql, /from public,anon,authenticated/);
});

test("Production agreement migration adds its acceptance timestamp and stays tenant and caller scoped", () => {
  const sql = migration("2027-03-25-production-madhouse-membership-agreement-acceptance.sql");
  assert.match(sql, /add column if not exists terms_accepted_at timestamptz/);
  assert.match(sql, /club_start_madhouse_public_joining/);
  assert.match(sql, /auth\.uid\(\)/);
  assert.match(sql, /slug='madhouse-gym' and active and member_joinable/);
  assert.match(sql, /terms_accepted_at=case when membership_terms_version is distinct/);
  assert.match(sql, /on conflict \(organisation_id,idempotency_key\) do nothing/);
  assert.match(sql, /from public,anon/);
  assert.doesNotMatch(sql, /a2b5bcde|in_1Uj3NE/);
});

test("Production existing-member management excludes isolated synthetic handover and requires operational cutoff", () => {
  const sql = migration("2027-03-26-production-existing-member-stripe-payment-management.sql");
  assert.doesNotMatch(sql, /create or replace function public\.club_record_isolated_synthetic_member_collection_handover/);
  assert.doesNotMatch(sql, /synthetic_handover boolean/);
  assert.match(sql, /operational_handover boolean/);
  assert.match(sql, /if not operational_handover or a\.collection_control<>'r12' then/);
  assert.match(sql, /confirmed_external_cutoff_at<=flow\.next_due_at/);
  assert.match(sql, /pending_provider_payments_reviewed_at is not null/);
  assert.match(sql, /create or replace function public\.club_confirm_existing_member_stripe_payment_method_replacement/);
  assert.match(sql, /grant execute on function public\.club_record_existing_member_stripe_event/);
});

test("Glow Stripe fulfilment is signed-event driven, tenant scoped, and idempotent", () => {
  const sql = migration("2027-03-13-glow-zone-stripe-customer-purchases.sql");
  assert.match(sql, /club_glow_prepare_stripe_purchase/);
  assert.match(sql, /club_glow_record_stripe_event/);
  assert.match(sql, /auth\.role\(\) is distinct from 'service_role'/);
  assert.match(sql, /o\.slug='madhouse-gym' and o\.active/);
  assert.match(sql, /on conflict\(organisation_id,idempotency_key\) do nothing/);
  assert.match(sql, /on conflict\(organisation_id,idempotency_key\) do nothing/);
  assert.match(sql, /revoke all on public\.club_glow_stripe_purchases,public\.club_glow_stripe_events from public,anon,authenticated/);
});
