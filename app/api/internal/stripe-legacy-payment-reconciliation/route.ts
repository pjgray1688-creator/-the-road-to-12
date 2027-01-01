import { randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { adminSupabase } from "@/lib/supabase-admin";
import { verifyInternalWorkerAuth } from "@/lib/internal-worker-auth";
import { readStripeMerchantConfig, stripeMerchantRequest, verifyStripeMerchantAccount, type StripeMerchantEntity } from "@/lib/stripe-merchant";
import { checkpointPaymentPage } from "@/lib/reconciliation-worker-progress";

export const runtime = "nodejs";
export const maxDuration = 300;
type Ref = string | { id: string } | null;
type Intent = { id: string; status: string; amount_received?: number; currency?: string; created?: number; customer?: Ref; latest_charge?: Ref; application?: Ref; application_fee_amount?: number; metadata?: Record<string, string> };
type Page = { data: Intent[]; has_more: boolean };
type Result = { allocated?: boolean; already_allocated?: boolean; reason?: string };
const idOf = (value: Ref | undefined) => typeof value === "string" ? value : value?.id ?? null;
const accounts: StripeMerchantEntity[] = ["madhouse_franchise", "madhouse_products_services"];
const START = Math.floor(Date.parse("2026-12-01T00:00:00Z") / 1000);
const BATCH_SIZE = 20;
const DEADLINE_MS = 220_000;
function safeError(error: unknown) {
  const value = error as { code?: unknown; message?: unknown } | null;
  return { code: typeof value?.code === "string" ? value.code.slice(0, 32) : "UNKNOWN", message: typeof value?.message === "string" ? value.message.replace(/https?:\/\/\S+|[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}|[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}|[A-Za-z0-9_-]{24,}/gi, "[redacted]").slice(0, 180) : "Request failed" };
}

function sqlErrorCode(error: unknown) {
  const value = error as { code?: unknown; cause?: { code?: unknown } } | null;
  const code = value?.code ?? value?.cause?.code;
  return typeof code === "string" && /^[0-9A-Z_]{1,32}$/.test(code) ? code : "UNKNOWN";
}

function stripeArgs(account: StripeMerchantEntity, stripeAccountId: string, intent: Intent) {
  const customer = idOf(intent.customer), charge = idOf(intent.latest_charge), app = idOf(intent.application), fee = intent.application_fee_amount;
  if (intent.status !== "succeeded" || !intent.id || !customer || !charge || !app?.startsWith("ca_")
    || !Number.isSafeInteger(fee) || (fee ?? 0) <= 0 || !Number.isSafeInteger(intent.amount_received)
    || (intent.amount_received ?? 0) <= 0 || intent.currency?.toUpperCase() !== "GBP" || !Number.isSafeInteger(intent.created)) return null;
  const metadata = intent.metadata ?? {};
  if (metadata.payment_attempt_id || metadata.join_request_id || metadata.glow_purchase_id || metadata.balance_topup_id) return null;
  return {
    p_provider_event_key: `recovery:${account}:${intent.id}`, p_account_key: account, p_stripe_account_id: stripeAccountId,
    p_payment_intent_reference: intent.id, p_charge_reference: charge, p_customer_reference: customer,
    p_amount_minor: intent.amount_received!, p_currency: intent.currency.toUpperCase(),
    p_created_at: new Date(intent.created! * 1000).toISOString(), p_connect_application_id: app,
    p_application_fee_minor: fee!,
  };
}

export async function GET(request: NextRequest) {
  const auth = verifyInternalWorkerAuth(request, [process.env.CRON_SECRET]);
  if (auth === "missing_configuration") return NextResponse.json({ error: "Stripe reconciliation worker authentication is not configured" }, { status: 503 });
  if (auth === "unauthorized") return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const admin = adminSupabase();
  const started = Date.now();
  const accountsResult: Record<string, { scanned: number; allocated: number; already_allocated: number; excluded: number; unresolved: number; failed: number; remaining: boolean }> = {};
  let anyFailure = false;
  for (const account of accounts) {
    const metrics: (typeof accountsResult)[string] = { scanned: 0, allocated: 0, already_allocated: 0, excluded: 0, unresolved: 0, failed: 0, remaining: false };
    accountsResult[account] = metrics;
    const token = randomUUID();
    const { data: claim, error: claimError } = await admin.rpc("club_claim_madhouse_reconciliation_page", { p_provider: "stripe", p_account: account, p_token: token });
    if (claimError) { anyFailure = true; metrics.failed++; console.error("[stripe-reconciliation] claim failed", { account, stage: "claim", ...safeError(claimError) }); continue; }
    const state = Array.isArray(claim) ? claim[0] : null;
    if (!state?.acquired) continue;
    let cursor: string | null = state.page_cursor ?? null;
    const createdAfter = state.initial_scan_complete ? Math.floor((Date.now() - 30 * 86400_000) / 1000) : START;
    let nextCursor: string | null = cursor;
    let finished = false;
    try {
      await verifyStripeMerchantAccount(account);
      const stripeAccountId = readStripeMerchantConfig(account).accountId;

      // Retry previously persisted exceptions on their own bounded queue. A
      // provider page cursor is never held indefinitely by one timed-out item.
      const { data: retryRows, error: retryReadError } = await admin.rpc("club_list_madhouse_stripe_reconciliation_failures", {
        p_account_key: account, p_limit: 2,
      });
      if (retryReadError) throw retryReadError;
      const dueFailures = (Array.isArray(retryRows) ? retryRows : []) as Array<Record<string, unknown>>;
      metrics.remaining ||= dueFailures.length > 1;
      for (const failure of dueFailures.slice(0, 1)) {
        const retryArgs = {
          p_provider_event_key: `recovery:${account}:${String(failure.payment_intent_reference)}`,
          p_account_key: account,
          p_stripe_account_id: String(failure.stripe_account_id),
          p_payment_intent_reference: String(failure.payment_intent_reference),
          p_charge_reference: String(failure.charge_reference),
          p_customer_reference: String(failure.customer_reference),
          p_amount_minor: Number(failure.amount_minor), p_currency: String(failure.currency),
          p_created_at: String(failure.provider_created_at),
          p_connect_application_id: String(failure.connect_application_id),
          p_application_fee_minor: Number(failure.application_fee_minor),
        };
        try {
          const { data, error } = await admin.rpc("club_reconcile_stripe_legacy_payment_intent_v2", retryArgs);
          if (error) throw error;
          const result = data as Result | null;
          const { error: resolveError } = await admin.rpc("club_resolve_madhouse_stripe_reconciliation_failure", {
            p_account_key: account, p_payment_intent_reference: retryArgs.p_payment_intent_reference,
            p_outcome: result?.reason ?? (result?.allocated ? "allocated" : "review_required"),
          });
          if (resolveError) throw resolveError;
          if (result?.already_allocated) metrics.already_allocated++;
          else if (result?.allocated) metrics.allocated++;
          else if (result?.reason === "no_verified_membership_match" || result?.reason === "multiple_memberships_need_manager_match") metrics.unresolved++;
          else metrics.excluded++;
        } catch (error) {
          metrics.failed++; anyFailure = true;
          const { error: queueError } = await admin.rpc("club_record_madhouse_stripe_reconciliation_failure", {
            p_account_key: account, p_payment_intent_reference: retryArgs.p_payment_intent_reference,
            p_charge_reference: retryArgs.p_charge_reference, p_customer_reference: retryArgs.p_customer_reference,
            p_stripe_account_id: retryArgs.p_stripe_account_id, p_connect_application_id: retryArgs.p_connect_application_id,
            p_amount_minor: retryArgs.p_amount_minor, p_provider_created_at: retryArgs.p_created_at,
            p_application_fee_minor: retryArgs.p_application_fee_minor, p_error_code: sqlErrorCode(error),
          });
          if (queueError) console.error("[stripe-reconciliation] deferred retry could not be scheduled", { account, stage: "retry_failure_queue", ...safeError(queueError) });
          console.error("[stripe-reconciliation] deferred retry failed", { account, stage: "queued_payment_reconcile", ...safeError(error) });
        }
      }

      const query = new URLSearchParams({ limit: String(BATCH_SIZE), "created[gte]": String(createdAfter) });
      if (cursor) query.set("starting_after", cursor);
      const page = await stripeMerchantRequest<Page>(account, `/payment_intents?${query}`);
      if (!Array.isArray(page.data) || typeof page.has_more !== "boolean" || (page.has_more && page.data.length === 0)) throw new Error("Stripe payment page is invalid");
      const accepted = page.data;
      nextCursor = accepted.at(-1)?.id ?? cursor;
      finished = !page.has_more;
      let pageFailed = false;
      let pageFailureRecorded = true;
      for (const intent of accepted) {
        if (Date.now() - started > DEADLINE_MS) { metrics.remaining = true; nextCursor = cursor; finished = false; break; }
        metrics.scanned++;
        try {
          const args = stripeArgs(account, stripeAccountId, intent);
          if (!args) { metrics.excluded++; continue; }
          const { data, error } = await admin.rpc("club_reconcile_stripe_legacy_payment_intent_v2", args);
          if (error) throw error;
          const result = data as Result | null;
          if (result?.already_allocated) metrics.already_allocated++;
          else if (result?.allocated) metrics.allocated++;
          else if (["no_verified_membership_match", "multiple_memberships_need_manager_match", "verified_contract_period_unavailable"].includes(result?.reason ?? "")) metrics.unresolved++;
          else metrics.excluded++;
        } catch (error) {
          metrics.failed++; pageFailed = true; anyFailure = true;
          const args = stripeArgs(account, stripeAccountId, intent);
          if (args) {
            const { error: queueError } = await admin.rpc("club_record_madhouse_stripe_reconciliation_failure", {
              p_account_key: account, p_payment_intent_reference: args.p_payment_intent_reference,
              p_charge_reference: args.p_charge_reference, p_customer_reference: args.p_customer_reference,
              p_stripe_account_id: args.p_stripe_account_id, p_connect_application_id: args.p_connect_application_id,
              p_amount_minor: args.p_amount_minor, p_provider_created_at: args.p_created_at,
              p_application_fee_minor: args.p_application_fee_minor, p_error_code: sqlErrorCode(error),
            });
            if (queueError) { pageFailureRecorded = false; console.error("[stripe-reconciliation] failure could not be queued", { account, stage: "failure_queue", ...safeError(queueError) }); }
          }
          console.error("[stripe-reconciliation] payment failed", { account, stage: "payment_reconcile", ...safeError(error) });
        }
      }
      ({ cursor: nextCursor, complete: finished } = checkpointPaymentPage({ currentCursor: cursor, nextCursor, hasMore: page.has_more, paymentFailed: pageFailed, failureRecorded: pageFailureRecorded }));
      const { error } = await admin.rpc("club_finish_madhouse_reconciliation_page", { p_provider: "stripe", p_account: account, p_token: token, p_next_cursor: nextCursor, p_page_complete: finished });
      if (error) { anyFailure = true; console.error("[stripe-reconciliation] checkpoint failed", { account, stage: "checkpoint", ...safeError(error) }); }
      metrics.remaining ||= !finished;
    } catch (error) {
      anyFailure = true; metrics.failed++;
      console.error("[stripe-reconciliation] account page failed", { account, stage: "provider_page", ...safeError(error) });
      await admin.rpc("club_finish_madhouse_reconciliation_page", { p_provider: "stripe", p_account: account, p_token: token, p_next_cursor: cursor, p_page_complete: false });
    }
  }
  console.info("[stripe-reconciliation] run complete", { accounts: accountsResult, failed_any: anyFailure, elapsed_ms: Date.now() - started });
  return NextResponse.json({ accounts: accountsResult, remaining: Object.values(accountsResult).some(row => row.remaining), failed: anyFailure });
}
