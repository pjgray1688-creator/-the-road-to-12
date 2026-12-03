import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { validateStripeCommerceRecoveryEvidence, type StripeRecoveryEvidence } from "../lib/stripe-commerce-recovery-evidence";

const migration = readFileSync(new URL("../supabase/migrations/2027-03-10-commerce-reporting-category-history-and-stripe-recovery.sql", import.meta.url), "utf8");
const action = readFileSync(new URL("../app/club/shop/actions.ts", import.meta.url), "utf8");
const ordersUi = readFileSync(new URL("../components/club-management-orders.tsx", import.meta.url), "utf8");
const categoryReport = readFileSync(new URL("../supabase/migrations/2026-11-13-club-finance-revenue-breakdowns.sql", import.meta.url), "utf8");
const captureChain = readFileSync(new URL("../supabase/migrations/2027-01-12-two-stripe-merchant-isolation.sql", import.meta.url), "utf8");

function evidence(overrides: Partial<StripeRecoveryEvidence> = {}): StripeRecoveryEvidence {
  const base: StripeRecoveryEvidence = {
    actorCanManageFinance: true,
    order: { id: "order-1", userId: "user-1", status: "pending_payment", currency: "GBP" },
    attempt: { id: "attempt-1", userId: "user-1", status: "pending", amountMinor: 100, sessionId: "cs_live_a1b2c3", accountId: "acct_1ABCxyz", paymentIntentId: null, customerId: null },
    accountId: "acct_1ABCxyz",
    session: { id: "cs_live_a1b2c3", status: "complete", paymentStatus: "paid", amountMinor: 100, currency: "gbp", customerId: "cus_123abc", paymentIntentId: "pi_123abc", metadata: { merchant_entity: "madhouse_products_services", payment_attempt_id: "attempt-1" } },
    intent: { id: "pi_123abc", status: "succeeded", amountReceived: 100, currency: "GBP", customerId: "cus_123abc", metadata: { merchant_entity: "madhouse_products_services", payment_attempt_id: "attempt-1" }, created: 1793404800 },
  };
  return { ...base, ...overrides };
}

test("real Stripe live and test Checkout Session identifiers pass evidence validation", () => {
  for (const id of ["cs_live_a1B2c3D4e5", "cs_test_a1B2c3D4e5"]) {
    const result = validateStripeCommerceRecoveryEvidence(evidence({
      attempt: { ...evidence().attempt, sessionId: id },
      session: { ...evidence().session, id },
    }));
    assert.equal(result.ok, true, id);
  }
  assert.equal(validateStripeCommerceRecoveryEvidence(evidence({
    attempt: { ...evidence().attempt, sessionId: "cs_invalid" },
    session: { ...evidence().session, id: "cs_invalid" },
  })).ok, false);
});

test("recovery requires matching succeeded provider evidence, amount, currency, account metadata and identity", () => {
  const valid = evidence();
  assert.equal(validateStripeCommerceRecoveryEvidence(valid).ok, true);
  const cases: Array<[string, StripeRecoveryEvidence]> = [
    ["incomplete checkout", { ...valid, session: { ...valid.session, status: "open" } }],
    ["not paid checkout", { ...valid, session: { ...valid.session, paymentStatus: "unpaid" } }],
    ["wrong checkout amount", { ...valid, session: { ...valid.session, amountMinor: 99 } }],
    ["wrong intent amount", { ...valid, intent: { ...valid.intent, amountReceived: 99 } }],
    ["wrong currency", { ...valid, intent: { ...valid.intent, currency: "USD" } }],
    ["wrong account", { ...valid, accountId: "acct_other" }],
    ["attempt routed to another account", { ...valid, attempt: { ...valid.attempt, accountId: "acct_other" } }],
    ["wrong merchant metadata", { ...valid, intent: { ...valid.intent, metadata: { ...valid.intent.metadata, merchant_entity: "madhouse_memberships" } } }],
    ["wrong attempt metadata", { ...valid, session: { ...valid.session, metadata: { ...valid.session.metadata, payment_attempt_id: "another-attempt" } } }],
    ["different payment intent", { ...valid, attempt: { ...valid.attempt, paymentIntentId: "pi_other" } }],
    ["different customer", { ...valid, intent: { ...valid.intent, customerId: "cus_other" } }],
    ["failed intent", { ...valid, intent: { ...valid.intent, status: "requires_payment_method" } }],
  ];
  for (const [label, invalid] of cases) assert.equal(validateStripeCommerceRecoveryEvidence(invalid).ok, false, label);
});

test("recovery uses the provider payment date and makes a repeated paid check idempotent", () => {
  const valid = evidence();
  const result = validateStripeCommerceRecoveryEvidence(valid);
  assert.equal(result.ok, true);
  if (result.ok) assert.equal(result.occurredAt, new Date(valid.intent.created * 1000).toISOString());
  const repeated = validateStripeCommerceRecoveryEvidence({
    ...valid,
    order: { ...valid.order, status: "paid" },
    attempt: { ...valid.attempt, status: "paid", paymentIntentId: valid.intent.id, customerId: valid.intent.customerId },
  });
  assert.deepEqual(repeated, { ok: true, alreadyPaid: true, occurredAt: result.ok ? result.occurredAt : "" });
});

test("refunded orders, prior fulfilment evidence and callers without finance permission are refused", () => {
  const valid = evidence();
  assert.deepEqual(validateStripeCommerceRecoveryEvidence({ ...valid, order: { ...valid.order, status: "refunded" } }), { ok: false, reason: "refunded" });
  assert.deepEqual(validateStripeCommerceRecoveryEvidence({ ...valid, hasPriorFulfilmentEvidence: true }), { ok: false, reason: "prior_fulfilment" });
  assert.deepEqual(validateStripeCommerceRecoveryEvidence({ ...valid, actorCanManageFinance: false }), { ok: false, reason: "permission" });
});

test("trusted SQL recovery serializes webhook races, captures canonically, dates and deduplicates only confirmed native payments", () => {
  assert.match(action, /hasCapability\(value\.organisation\.id, value\.userId, "finance\.manage"\)/);
  assert.match(action, /validateStripeCommerceRecoveryEvidence/);
  assert.match(action, /p_provider_occurred_at: decision\.occurredAt/);
  assert.match(migration, /select \* into a from public\.club_payment_attempts where id=p_attempt_id for update/);
  assert.match(migration, /club_record_stripe_commerce_event\(/);
  assert.match(captureChain, /perform public\.club_capture_payment_attempt\(a\.id,p_payment_intent_id\)/);
  assert.match(migration, /if coalesce\(\(outcome->>'ignored'\)::boolean,false\) or not exists\([\s\S]*club_payments[\s\S]*status='paid'/);
  assert.match(migration, /set created_at=p_provider_occurred_at/);
  assert.match(migration, /payment_intent_reference=p_payment_intent_id and not r12_duplicate/);
  assert.match(migration, /club_audit_events/);
  assert.match(ordersUi, /Check stored Stripe payment/);
});

test("recovery database privilege boundary remains service-role only", () => {
  assert.match(migration, /revoke all on function public\.club_recover_stripe_commerce_checkout\([\s\S]*from public,anon,authenticated/);
  assert.match(migration, /grant execute on function public\.club_recover_stripe_commerce_checkout\([\s\S]*to service_role/);
  assert.match(migration, /auth\.role\(\) is distinct from 'service_role'/);
  assert.match(migration, /club_capability_allowed\(a\.organisation_id,p_actor_user_id,'finance\.manage'\)/);
});

test("Supplements remain an explicit finance category and contribute their allocated order revenue", () => {
  assert.match(categoryReport, /'supplements'/);
  assert.match(categoryReport, /coalesce\(i\.reporting_category,'uncategorized'\) category/);
  assert.match(categoryReport, /sum\(allocated_minor[\s\S]*from line_values group by category/);
  assert.match(categoryReport, /jsonb_build_object\('category',c\.category,'sales_minor'/);
  assert.match(categoryReport, /'net_minor',coalesce\(s\.sales_minor,0\)-coalesce\(r\.refund_minor,0\)/);
});
