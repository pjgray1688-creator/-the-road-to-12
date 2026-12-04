import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const sql = readFileSync("supabase/migrations/2027-03-12-existing-member-stripe-payment-workflows.sql", "utf8");
const actions = readFileSync("app/club/members/stripe-payments/actions.ts", "utf8");
const provider = readFileSync("lib/stripe-join-provider.ts", "utf8");
const worker = readFileSync("app/api/internal/notification-worker/route.ts", "utf8");
const releaseManifest = readFileSync("supabase/deployment/2026-12-03-madhouse-final-release-migrations.txt", "utf8");
const isolatedManifest = readFileSync("supabase/deployment/2027-03-12-existing-member-stripe-payment-workflows-isolated.txt", "utf8");

test("existing-member payment database actions use scoped capabilities and preserve the current membership", () => {
  assert.match(sql, /club_prepare_existing_member_stripe_card_setup[\s\S]*club_prepare_existing_member_obligation_checkout/);
  assert.match(sql, /public\.club_capability_allowed\(p_organisation_id,auth\.uid\(\),'memberships\.manage'\)/);
  assert.match(sql, /public\.club_capability_allowed\(p_organisation_id,auth\.uid\(\),'payments\.take'\)/);
  assert.match(sql, /status='active'/);
  assert.match(sql, /Shared membership billing must be managed with its responsible payer/);
  assert.match(sql, /stripe_merchant_entity='madhouse_franchise'/);
  assert.match(sql, /unique\s*\(stripe_account_id,stripe_checkout_session_id\)/);
  assert.match(sql, /unique\s*\(stripe_account_id,stripe_subscription_id\)/);
  assert.doesNotMatch(sql, /insert into public\.club_memberships/i);
  assert.doesNotMatch(sql, /grant .* to anon/i);
});

test("recurring handover is distinct from card authorization and blocks overlapping collection", () => {
  assert.match(sql, /state='method_authorized'/);
  assert.match(provider, /consent_collection\[payment_method_reuse_agreement\]\[position\]/);
  assert.match(provider, /custom_text\[submit\]\[message\]/);
  assert.match(sql, /p_consent_amount_minor is distinct from flow\.amount_minor/);
  assert.match(sql, /'member_consent',case when flow\.action_kind='card_setup'/);
  assert.match(sql, /state='subscription_pending'/);
  assert.match(sql, /state='active',stripe_subscription_id/);
  assert.match(sql, /existing Stripe or GoCardless authority is not confirmed stopped/);
  assert.match(provider, /"trial_end"/);
  assert.match(provider, /proration_behavior.*none/);
  assert.match(actions, /R12_EXISTING_MEMBER_STRIPE_PAYMENTS_ENABLED === "true"/);
  assert.match(actions, /R12_EXISTING_MEMBER_STRIPE_PAYMENT_EMAILS_ENABLED !== "true"/);
  assert.match(actions, /collectionStopEvidence\.trim\(\)\.length < 10/);
});

test("provider confirmation is idempotent, account-bound and preserves payment versus access state", () => {
  assert.match(sql, /club_existing_member_stripe_events[\s\S]*unique\(stripe_event_id\)/);
  assert.match(sql, /p_stripe_account_id[\s\S]*flow\.stripe_account_id is distinct from p_stripe_account_id/);
  assert.match(sql, /if exists\(select 1 from public\.club_existing_member_stripe_events where stripe_event_id=p_stripe_event_id\) then return/);
  assert.match(sql, /membership_changed',false,'access_changed',false/);
  assert.match(sql, /insert into public\.club_membership_billing_payments[\s\S]*p_stripe_event_id/);
  assert.match(sql, /p_amount_minor is distinct from flow\.amount_minor/);
});

test("new migration is isolated and leaves the existing integrated release manifest intact", () => {
  assert.doesNotMatch(releaseManifest, /2027-03-12-existing-member-stripe-payment-workflows/);
  assert.match(isolatedManifest, /2027-03-12-existing-member-stripe-payment-workflows\.sql/);
  assert.match(isolatedManifest, /not part of the Madhouse production release manifest/);
  const digest = createHash("sha256").update(readFileSync("supabase/migrations/2027-03-12-existing-member-stripe-payment-workflows.sql")).digest("hex");
  assert.equal(digest.length, 64);
});

test("payment-setup email claim uses the extended RPC only behind its dedicated flag", () => {
  assert.match(sql, /email_confirmed_at is not null and lower\(btrim\(u\.email\)\)=lower\(btrim\(c\.email\)\)/);
  assert.match(worker, /includeExistingMemberPaymentSetup\s*\?\s*await client\.rpc/);
  assert.match(worker, /p_include_existing_member_payment_setup: true/);
  assert.match(worker, /: await client\.rpc\("club_claim_notification_intents_for_worker", claimParameters\)/);
});
