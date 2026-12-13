import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const migration = readFileSync("supabase/migrations/2027-03-18-existing-member-stripe-payment-management.sql", "utf8");
const coreMigration = readFileSync("supabase/migrations/2027-03-12-existing-member-stripe-payment-workflows.sql", "utf8");
const isolated = readFileSync("supabase/deployment/2027-03-12-existing-member-stripe-payment-workflows-isolated.txt", "utf8");
const production = readFileSync("supabase/deployment/2026-12-03-madhouse-final-release-migrations.txt", "utf8");
const webhook = readFileSync("app/api/webhooks/stripe/route.ts", "utf8");
const action = readFileSync("app/club/members/stripe-payments/actions.ts", "utf8");
const provider = readFileSync("lib/stripe-join-provider.ts", "utf8");
const profile = readFileSync("app/club/members/[userId]/page.tsx", "utf8");
const ui = readFileSync("components/club-existing-member-stripe-payments.tsx", "utf8");

test("payment management schema and RPCs are forward-only, isolated and tenant/capability scoped", () => {
  assert.match(isolated, /2027-03-18-existing-member-stripe-payment-management\.sql/);
  assert.doesNotMatch(production, /2027-03-18-existing-member-stripe-payment-management/);
  assert.match(migration, /security definer set search_path=pg_catalog,public/);
  assert.match(migration, /club_capability_allowed\(p_organisation_id,auth\.uid\(\),'memberships\.manage'\)/);
  assert.match(migration, /auth\.role\(\)<>'service_role'/);
  assert.match(migration, /stripe_payment_method_last4/);
  assert.match(migration, /stripe_card_exp_month/);
  assert.match(migration, /club_existing_member_single_recurring_flow_uq/);
  assert.match(migration, /state in \('active','subscription_pending'\)/);
  assert.doesNotMatch(migration, /insert into public\.club_memberships/i);
});

test("card details are obtained from the verified Stripe customer and only exposed as a masked authorized projection", () => {
  assert.match(webhook, /verifyStripeSignature\(body/);
  assert.match(webhook, /retrieveExistingMemberStripePaymentMethod\(paymentMethodId\)/);
  assert.match(webhook, /paymentMethod\.customer !== customerId/);
  assert.match(webhook, /club_store_existing_member_stripe_payment_method_details/);
  assert.match(migration, /flow\.stripe_customer_id is distinct from p_customer_id/);
  assert.match(migration, /p_stripe_account_id/);
  assert.match(migration, /'card_last4',f\.stripe_payment_method_last4/);
  assert.doesNotMatch(migration, /'card_number'|'cvc'|'pan'/i);
  assert.match(profile, /club_list_customer_existing_member_stripe_flows/);
  assert.match(ui, /Expires/);
});

test("profile carries the complete provider Checkout URL unchanged and shows terms, confirmation and retry state", () => {
  assert.match(action, /const session = await createExistingMemberStripeSetupSession/);
  assert.match(action, /new URL\(session\.url\)\.origin/);
  assert.match(action, /p_checkout_url: session\.url/);
  assert.match(action, /return \{ ok: true, url: session\.url, flowId: flow\.flow_id/);
  assert.match(ui, /setOpenLink\(\{ url: result\.url, flowId: result\.flowId \}\)/);
  assert.match(ui, /href=\{displayedLink\.url\}/);
  assert.match(ui, /clipboard\?\.writeText\(displayedLink\.url\)/);
  assert.match(ui, /navigator\.share/);
  assert.match(ui, /amount_minor/);
  assert.match(ui, /I confirm the amount, frequency and next collection date/);
  assert.match(ui, /Link expired · safe to retry/);
  assert.match(ui, /router\.refresh\(\), 8000/);
});

test("replacement updates only an active R12 Stripe subscription and records the exact confirmed card", () => {
  assert.match(provider, /replaceExistingMemberStripeSubscriptionPaymentMethod/);
  assert.match(provider, /default_payment_method: input\.paymentMethodId/);
  assert.match(provider, /r12-existing-member-card-replacement-/);
  assert.match(migration, /Only the current R12-managed Stripe subscription can have its saved card replaced/);
  assert.match(migration, /provider_authority_state<>'active'/);
  assert.match(migration, /collection_status<>'ready'/);
  assert.match(migration, /collection_control<>'r12'/);
  assert.match(action, /club_prepare_existing_member_stripe_payment_method_replacement/);
  assert.match(action, /updated\.customer !== context\.stripe_customer_id/);
  assert.match(action, /club_confirm_existing_member_stripe_payment_method_replacement/);
  assert.match(migration, /collection_started',false/);
});

test("expired and canceled setup attempts are recorded by signed event and retries use separate flow IDs", () => {
  assert.match(webhook, /club_record_existing_member_stripe_setup_expiry/);
  assert.match(migration, /'checkout\.session\.expired','setup_intent\.canceled'/);
  assert.match(migration, /state=next_state/);
  assert.match(ui, /crypto\.randomUUID\(\)/);
  assert.match(coreMigration, /unique \(organisation_id,action_kind,idempotency_key\)/);
});
