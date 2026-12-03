import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { NextRequest } from "next/server";
import { GET as runWorkerRoute } from "../app/api/internal/membership-billing-worker/route";
import { createGoCardlessPayment, GoCardlessRequestError } from "../lib/gocardless-join-provider";
import { goCardlessChargeDate, goCardlessMandateEvent, goCardlessPaymentEvent, isGoCardlessPaymentReference, runGoCardlessCollections } from "../lib/gocardless-recurring";
import { verifyGoCardlessSignature } from "../lib/join-provider-crypto";

const migration = readFileSync("supabase/migrations/2026-12-02-gocardless-recurring-collections.sql", "utf8");
const accountRoutingMigration = readFileSync("supabase/migrations/2026-12-01-gocardless-account-routing.sql", "utf8");
const accountLinkRoleFix = readFileSync("supabase/migrations/2027-02-18-gocardless-arrangement-link-role-context.sql", "utf8");
const webhook = readFileSync("app/api/webhooks/gocardless/route.ts", "utf8");
const mandateReturn = readFileSync("app/api/club/join/gocardless/complete/route.ts", "utf8");
const memberProfile = readFileSync("app/club/members/[userId]/page.tsx", "utf8");

function withGoCardlessToken<T>(fn: () => Promise<T>) {
  const original = process.env.GOCARDLESS_ACCESS_TOKEN;
  const originalEnabled = process.env.R12_GOCARDLESS_COLLECTIONS_ENABLED;
  const accountNames = ["GOCARDLESS_CARLTON_ACCESS_TOKEN", "GOCARDLESS_CARLTON_WEBHOOK_SECRET", "GOCARDLESS_CARLTON_ENVIRONMENT", "GOCARDLESS_ROTHERHAM_ACCESS_TOKEN", "GOCARDLESS_ROTHERHAM_WEBHOOK_SECRET", "GOCARDLESS_ROTHERHAM_ENVIRONMENT"];
  const accountValues = accountNames.map(name => process.env[name]);
  process.env.GOCARDLESS_ACCESS_TOKEN = "not-a-real-token";
  for (const [index, name] of accountNames.entries()) process.env[name] = index % 3 === 2 ? "sandbox" : `test-${name.toLowerCase()}`;
  process.env.R12_GOCARDLESS_COLLECTIONS_ENABLED = "true";
  return fn().finally(() => {
    if (original === undefined) delete process.env.GOCARDLESS_ACCESS_TOKEN; else process.env.GOCARDLESS_ACCESS_TOKEN = original;
    if (originalEnabled === undefined) delete process.env.R12_GOCARDLESS_COLLECTIONS_ENABLED; else process.env.R12_GOCARDLESS_COLLECTIONS_ENABLED = originalEnabled;
    accountNames.forEach((name, index) => { if (accountValues[index] === undefined) delete process.env[name]; else process.env[name] = accountValues[index]; });
  });
}

test("collection worker is disabled by default and performs no claim or provider request", async () => {
  const original = process.env.R12_GOCARDLESS_COLLECTIONS_ENABLED;
  delete process.env.R12_GOCARDLESS_COLLECTIONS_ENABLED;
  let rpcCalls = 0;
  let paymentCalls = 0;
  try {
    const result = await runGoCardlessCollections({ rpc: async () => { rpcCalls++; throw new Error("must remain disabled"); } }, async () => {
      paymentCalls++;
      throw new Error("must remain disabled");
    });
    assert.deepEqual(result, { enabled: false, claimed: 0, created: 0, resumable: 0, failed: 0, scheduleMismatch: 0 });
    assert.equal(rpcCalls, 0);
    assert.equal(paymentCalls, 0);
  } finally {
    if (original === undefined) delete process.env.R12_GOCARDLESS_COLLECTIONS_ENABLED;
    else process.env.R12_GOCARDLESS_COLLECTIONS_ENABLED = original;
  }
});

test("due collection sends the trusted claim amount with a stable provider idempotency key", async () => {
  const token = process.env.GOCARDLESS_ACCESS_TOKEN; const environment = process.env.GOCARDLESS_ENVIRONMENT;
  process.env.GOCARDLESS_ACCESS_TOKEN = "not-real"; process.env.GOCARDLESS_ENVIRONMENT = "sandbox";
  let request: { url: string; init?: RequestInit } | undefined;
  const fetcher = (async (url: string | URL | Request, init?: RequestInit) => {
    request = { url: String(url), init };
    return new Response(JSON.stringify({ payments: { id: "PM123", amount: 4999, currency: "GBP", status: "pending_submission", charge_date: "2027-01-08", links: { mandate: "MD123" } } }), { status: 201 });
  }) as typeof fetch;
  try {
    await createGoCardlessPayment({ obligationId: "obligation-1", arrangementId: "arrangement-1", mandateId: "MD123", amountMinor: 4999, currency: "GBP", description: "January membership", chargeDate: "2099-02-01" }, fetcher);
    assert.equal(request?.url, "https://api-sandbox.gocardless.com/payments");
    assert.equal(new Headers(request?.init?.headers).get("idempotency-key"), "r12-membership-obligation-1");
    assert.deepEqual(JSON.parse(String(request?.init?.body)), { payments: { amount: 4999, currency: "GBP", charge_date: "2099-02-01", description: "January membership", metadata: { obligation_id: "obligation-1", arrangement_id: "arrangement-1" }, links: { mandate: "MD123" } } });
  } finally { if (token === undefined) delete process.env.GOCARDLESS_ACCESS_TOKEN; else process.env.GOCARDLESS_ACCESS_TOKEN = token; if (environment === undefined) delete process.env.GOCARDLESS_ENVIRONMENT; else process.env.GOCARDLESS_ENVIRONMENT = environment; }
});

test("worker persists provider IDs and one provider failure does not stop another member", async () => withGoCardlessToken(async () => {
  const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
  const rows = ["one", "two"].map((id, index) => ({ id, arrangement_id: `arr-${id}`, membership_id: `member-${id}`, amount_minor: 4200, currency: "GBP", provider_subscription_reference: `MD-${id}`, provider_account_key: index ? "rotherham" : "carlton", period_key: "2099-02-01", next_due_at: "2099-02-01T00:00:00.000Z" }));
  const client = { rpc: async (name: string, args: Record<string, unknown>) => { calls.push({ name, args }); return name === "club_claim_due_gocardless_collections" ? { data: rows, error: null } : name === "club_authorize_gocardless_collection_submission" ? { data: { authorized: true }, error: null } : { data: {}, error: null }; } };
  const result = await runGoCardlessCollections(client, async input => {
    assert.equal(input.chargeDate, "2099-02-01");
    if (input.obligationId === "one") throw new GoCardlessRequestError("validation rejected", 422);
    return { id: "PM-two", amount: 4200, currency: "GBP", status: "pending_submission", charge_date: "2099-02-01" };
  }, "worker-test");
  assert.deepEqual(result, { enabled: true, claimed: 2, created: 1, resumable: 0, failed: 1, scheduleMismatch: 0 });
  assert.equal(calls.some(call => call.name === "club_fail_gocardless_collection_attempt" && call.args.p_obligation_id === "one"), true);
  assert.equal(calls.some(call => call.name === "club_store_gocardless_collection" && call.args.p_provider_payment_id === "PM-two"), true);
}));

test("ambiguous provider failures remain resumable and reuse the same logical claim", async () => withGoCardlessToken(async () => {
  const calls: string[] = [];
  const client = { rpc: async (name: string) => { calls.push(name); return name === "club_claim_due_gocardless_collections" ? { data: [{ id: "same-obligation", arrangement_id: "a", membership_id: "m", amount_minor: 1000, currency: "GBP", provider_subscription_reference: "MD1", provider_account_key: "carlton", period_key: "2099-02-01", next_due_at: "2099-02-01T00:00:00.000Z" }], error: null } : name === "club_authorize_gocardless_collection_submission" ? { data: { authorized: true }, error: null } : { data: {}, error: null }; } };
  const result = await runGoCardlessCollections(client, async () => { throw new GoCardlessRequestError("timeout", 0); }, "worker-test");
  assert.equal(result.resumable, 1);
  assert.equal(calls.includes("club_fail_gocardless_collection_attempt"), false);
  assert.match(migration, /collection_claimed_at<now\(\)-make_interval/);
  assert.match(readFileSync("supabase/migrations/2026-09-28-club-membership-billing-dunning.sql", "utf8"), /unique \(arrangement_id, period_key\)/i);
}));

test("provider-adjusted charge dates are persisted and flagged without a second payment", async () => withGoCardlessToken(async () => {
  const calls: string[] = [];
  const client = { rpc: async (name: string) => { calls.push(name); return name === "club_claim_due_gocardless_collections"
    ? { data: [{ id: "date-obligation", arrangement_id: "a", membership_id: "m", amount_minor: 1000, currency: "GBP", provider_subscription_reference: "MD1", provider_account_key: "carlton", period_key: "2099-02-01", next_due_at: "2099-02-01T00:00:00Z" }], error: null }
    : name === "club_authorize_gocardless_collection_submission" ? { data: { authorized: true }, error: null } : { data: {}, error: null }; } };
  const result = await runGoCardlessCollections(client, async input => ({ id: "PM-adjusted", amount: 1000, currency: "GBP", status: "pending_submission", charge_date: "2099-02-02" }), "worker-test");
  assert.equal(result.created, 1);
  assert.equal(result.scheduleMismatch, 1);
  assert.equal(calls.filter(name => name === "club_store_gocardless_collection").length, 1);
  assert.equal(calls.filter(name => name === "club_flag_gocardless_charge_date_mismatch").length, 1);
}));

test("worker rechecks collection authority after claim and skips provider submission when suspended", async () => withGoCardlessToken(async () => {
  let paymentCalls = 0;
  const names: string[] = [];
  const client = { rpc: async (name: string) => {
    names.push(name);
    if (name === "club_claim_due_gocardless_collections") return { data: [{ id: "suspended", arrangement_id: "a", membership_id: "m", amount_minor: 1000, currency: "GBP", provider_subscription_reference: "MD1", provider_account_key: "carlton", period_key: "2099-02-01", next_due_at: "2099-02-01T00:00:00.000Z" }], error: null };
    if (name === "club_authorize_gocardless_collection_submission") return { data: { authorized: false, reason: "arrangement_or_collection_suspended" }, error: null };
    return { data: {}, error: null };
  } };
  const result = await runGoCardlessCollections(client, async () => { paymentCalls++; throw new Error("must not submit"); }, "worker-test");
  assert.equal(result.resumable, 1);
  assert.equal(paymentCalls, 0);
  assert.equal(names.includes("club_authorize_gocardless_collection_submission"), true);
  const safetyMigration = readFileSync("supabase/migrations/2026-12-05-madhouse-collection-submission-safety.sql", "utf8");
  assert.match(safetyMigration, /a\.collection_control='r12'/);
  assert.match(safetyMigration, /emergency_suspended_at is not null/);
}));

test("provider configuration and worker endpoint fail closed", async () => {
  const token = process.env.GOCARDLESS_ACCESS_TOKEN; const environment = process.env.GOCARDLESS_ENVIRONMENT; const worker = process.env.R12_BILLING_WORKER_SECRET; const cron = process.env.CRON_SECRET;
  const enabled = process.env.R12_GOCARDLESS_COLLECTIONS_ENABLED;
  delete process.env.GOCARDLESS_ACCESS_TOKEN; delete process.env.GOCARDLESS_ENVIRONMENT; delete process.env.R12_BILLING_WORKER_SECRET; delete process.env.CRON_SECRET;
  process.env.R12_GOCARDLESS_COLLECTIONS_ENABLED = "true";
  try {
    const client = { rpc: async () => { throw new Error("must not claim"); } };
    await assert.rejects(runGoCardlessCollections(client), /carlton GoCardless account is not configured/);
    const response = await runWorkerRoute(new NextRequest("https://app.test/api/internal/membership-billing-worker"));
    assert.equal(response.status, 503);
    process.env.R12_BILLING_WORKER_SECRET = "worker-test-secret";
    const unauthorised = await runWorkerRoute(new NextRequest("https://app.test/api/internal/membership-billing-worker"));
    assert.equal(unauthorised.status, 401);
  } finally {
    if (token !== undefined) process.env.GOCARDLESS_ACCESS_TOKEN = token; else delete process.env.GOCARDLESS_ACCESS_TOKEN;
    if (environment !== undefined) process.env.GOCARDLESS_ENVIRONMENT = environment; else delete process.env.GOCARDLESS_ENVIRONMENT;
    for (const name of ["GOCARDLESS_CARLTON_ACCESS_TOKEN", "GOCARDLESS_CARLTON_WEBHOOK_SECRET", "GOCARDLESS_CARLTON_ENVIRONMENT", "GOCARDLESS_ROTHERHAM_ACCESS_TOKEN", "GOCARDLESS_ROTHERHAM_WEBHOOK_SECRET", "GOCARDLESS_ROTHERHAM_ENVIRONMENT"]) delete process.env[name];
    if (worker !== undefined) process.env.R12_BILLING_WORKER_SECRET = worker; else delete process.env.R12_BILLING_WORKER_SECRET;
    if (cron !== undefined) process.env.CRON_SECRET = cron; else delete process.env.CRON_SECRET;
    if (enabled !== undefined) process.env.R12_GOCARDLESS_COLLECTIONS_ENABLED = enabled; else delete process.env.R12_GOCARDLESS_COLLECTIONS_ENABLED;
  }
});

test("invalid GoCardless mode fails before the worker claims collection rows", async () => {
  const accountNames = ["GOCARDLESS_CARLTON_ACCESS_TOKEN", "GOCARDLESS_CARLTON_WEBHOOK_SECRET", "GOCARDLESS_CARLTON_ENVIRONMENT", "GOCARDLESS_ROTHERHAM_ACCESS_TOKEN", "GOCARDLESS_ROTHERHAM_WEBHOOK_SECRET", "GOCARDLESS_ROTHERHAM_ENVIRONMENT"];
  const accountValues = accountNames.map(name => process.env[name]);
  const enabled = process.env.R12_GOCARDLESS_COLLECTIONS_ENABLED;
  process.env.GOCARDLESS_CARLTON_ACCESS_TOKEN = "not-real"; process.env.GOCARDLESS_CARLTON_WEBHOOK_SECRET = "secret"; process.env.GOCARDLESS_CARLTON_ENVIRONMENT = "production";
  process.env.GOCARDLESS_ROTHERHAM_ACCESS_TOKEN = "not-real"; process.env.GOCARDLESS_ROTHERHAM_WEBHOOK_SECRET = "secret"; process.env.GOCARDLESS_ROTHERHAM_ENVIRONMENT = "sandbox";
  process.env.R12_GOCARDLESS_COLLECTIONS_ENABLED = "true";
  let claimed = false;
  try {
    await assert.rejects(runGoCardlessCollections({ rpc: async () => { claimed = true; return { data: [], error: null }; } }), /carlton GoCardless account is not configured/);
    assert.equal(claimed, false);
  } finally { accountNames.forEach((name,index)=>{if(accountValues[index]===undefined) delete process.env[name]; else process.env[name]=accountValues[index];}); if (enabled !== undefined) process.env.R12_GOCARDLESS_COLLECTIONS_ENABLED = enabled; else delete process.env.R12_GOCARDLESS_COLLECTIONS_ENABLED; }
});

test("signed payment webhooks map lifecycle and ignore unsupported events", () => {
  const body = JSON.stringify({ events: [] }); const secret = "secret";
  assert.equal(verifyGoCardlessSignature(body, createHmac("sha256", secret).update(body).digest("hex"), secret), true);
  for (const action of ["created", "submitted", "confirmed", "paid_out", "failed", "cancelled", "charged_back", "retry_scheduled"]) {
    assert.equal(goCardlessPaymentEvent({ id: "EV1", resource_type: "payments", action, created_at: "2027-01-01T00:00:00Z", links: { payment: "PM1" } })?.status, action);
  }
  // GoCardless Dashboard test webhooks use the same Event structure: an event
  // id/time, resource_type/action, and resource links. A `confirmed` payment is
  // accepted as an observation even when it is not an R12-created collection.
  const dashboardTestEvent = { id: "EVTEST8XP9DCPK", resource_type: "payments", action: "confirmed", created_at: "2026-12-01T16:00:00.000Z", links: { payment: "PMTEST123", customer: "CUTEST123", mandate: "MDTEST123", organisation: "ORTEST123" }, details: {} };
  assert.deepEqual(goCardlessPaymentEvent(dashboardTestEvent), { reference: "PMTEST123", status: "confirmed", occurredAt: "2026-12-01T16:00:00.000Z", failureReason: null, retryExpected: false });
  assert.equal(isGoCardlessPaymentReference("index_ID_123"), false);
  assert.equal(isGoCardlessPaymentReference("PMTEST123"), true);
  assert.match(webhook, /if \(!isGoCardlessPaymentReference\(payment\.reference\)\) continue/);
  assert.match(webhook, /stage,\s*code: safeSqlState\(error\)/);
  assert.equal(goCardlessPaymentEvent({ id: "EV1", resource_type: "payments", action: "resubmission_requested", created_at: "2027-01-01T00:00:00Z", links: { payment: "PM1" } })?.status, "retry_scheduled");
  assert.equal(goCardlessPaymentEvent({ id: "EV1", resource_type: "payments", action: "customer_approval_granted", created_at: "2027-01-01T00:00:00Z", links: { payment: "PM1" } })?.status, "submitted");
  assert.equal(goCardlessMandateEvent({ id: "EV2", resource_type: "mandates", action: "cancelled", created_at: "2027-01-01T00:00:00Z", links: { mandate: "MD1" } })?.status, "cancelled");
});

test("provider charge date preserves the London calendar date across UTC boundaries", () => {
  assert.equal(goCardlessChargeDate("2099-01-01"), "2099-01-01");
  assert.equal(goCardlessChargeDate("2099-06-30T23:30:00.000Z"), "2099-07-01");
  assert.throws(() => goCardlessChargeDate("not-a-date"), /invalid/);
});

test("database lifecycle is duplicate-safe, ordered, success-once, and calendar-month based", () => {
  assert.match(migration, /club_billing_obligation_gc_payment_uq/);
  assert.match(migration, /club_billing_arrangement_gc_mandate_uq/);
  assert.match(migration, /for update of ob skip locked/);
  assert.match(migration, /provider_payment_reference is null/);
  assert.match(migration, /if not found then return jsonb_build_object\('duplicate',true/);
  assert.match(migration, /p_occurred_at<o\.last_provider_event_at/);
  assert.match(migration, /was_settled:=o\.collection_settled_at is not null/);
  assert.match(migration, /if not was_settled then/);
  assert.match(migration, /club_next_membership_billing_due/);
  assert.match(migration, /state='grace'/);
  assert.match(migration, /provider_retry_expected/);
  assert.match(migration, /if was_settled then.*coverage_paid_through_at=restored_paid_through/s);
  assert.match(migration, /provider_authority_state='active'/);
  assert.match(migration, /p_provider_status<>'active'.*state='cancelled'/s);
  assert.match(migration, /club_prepare_recurring_mandate_attempt/);
  assert.match(migration, /club_membership_billing_obligations set provider_subscription_reference=p_mandate_id/);
  assert.match(migration, /a\.provider_account_key in \('carlton','rotherham'\)[\s\S]*ob\.provider_account_key=a\.provider_account_key/);
  assert.doesNotMatch(migration, /insert into public.club_membership_billing_obligations[\s\S]*from public.club_membership_billing_arrangements a[\s\S]*where a.provider_type='gocardless' and a.frequency='monthly' and a.state='active'/);
  assert.ok(accountLinkRoleFix.includes("auth\\.role"));
  assert.ok(accountLinkRoleFix.includes("service_role"));
  assert.ok(accountLinkRoleFix.includes("actor_role") && accountLinkRoleFix.includes("club_members") && accountLinkRoleFix.includes("active"));
  assert.match(accountLinkRoleFix, /after_fn\.prosecdef is distinct from before_fn\.prosecdef/);
  assert.match(accountRoutingMigration, /gocardless_account_key[\s\S]*join public\.club_locations/);
  assert.match(accountRoutingMigration, /Existing provider arrangements remain unclassified/);
  assert.match(accountRoutingMigration, /club_set_gocardless_arrangement_account/);
  assert.doesNotMatch(migration, /update public\.club_members\s+set/i);
  assert.doesNotMatch(migration, /coach_permissions|coach_client/);
});

test("webhook and staff surfaces use recurring reconciliation state", () => {
  assert.match(webhook, /club_reconcile_gocardless_collection_event/);
  assert.match(webhook, /club_reconcile_gocardless_mandate_event/);
  assert.match(webhook, /verifyGoCardlessSignature/);
  assert.match(webhook, /reason: signature \? "signature_unmatched" : "signature_missing"/);
  assert.match(webhook, /reason: "payload_invalid"/);
  assert.match(webhook, /accountOwnsPayment/);
  assert.match(webhook, /accountOwnsArrangement/);
  assert.match(webhook, /club_record_gocardless_account_event/);
  assert.match(webhook, /accountSecretsConfigured/);
  assert.ok(webhook.indexOf("club_record_join_provider_event") < webhook.indexOf("club_reconcile_gocardless_mandate_event"), "join activation must create the arrangement before mandate reconciliation");
  assert.match(mandateReturn, /club_reconcile_gocardless_mandate_event/);
  assert.match(memberProfile, /provider_status/);
  assert.match(memberProfile, /action_required_reason/);
  assert.match(migration, /provider_payment_reference.*club_list_customer_billing/s);
  assert.match(readFileSync("supabase/deployment/2026-11-22-madhouse-launch-migrations.txt", "utf8"), /2026-12-02-gocardless-recurring-collections\.sql/);
});
