import { randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { adminSupabase } from "@/lib/supabase-admin";
import { verifyInternalWorkerAuth } from "@/lib/internal-worker-auth";
import { readGoCardlessAccountConfig, retrieveGoCardlessPaymentPage, type GoCardlessAccountKey } from "@/lib/gocardless-account-reconciliation";
import { retrieveGoCardlessCustomer, retrieveGoCardlessMandate } from "@/lib/gocardless-join-provider";
import { checkpointPaymentPage, resolveMandateOwnedCustomer } from "@/lib/reconciliation-worker-progress";

export const runtime = "nodejs";
export const maxDuration = 300;
const BATCH_SIZE = 20;
const DEADLINE_MS = 220_000;
const START = "2026-12-01T00:00:00Z";
type Result = { allocated?: boolean; already_allocated?: boolean; reason?: string };
const reviewReasons = new Set(["provider_customer_identity_unlinked", "membership_match_not_unique", "payment_date_not_near_billing_boundary", "billing_period_already_covered_or_overlapping"]);
function safeError(error: unknown) {
  const value = error as { code?: unknown; message?: unknown; details?: unknown; hint?: unknown } | null;
  return { code: typeof value?.code === "string" ? value.code.slice(0, 32) : "UNKNOWN", message: typeof value?.message === "string" ? value.message.replace(/https?:\/\/\S+|[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}|[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}|[A-Za-z0-9_-]{24,}/gi, "[redacted]").slice(0, 180) : "Request failed" };
}

export async function GET(request: NextRequest) {
  const auth = verifyInternalWorkerAuth(request, [process.env.CRON_SECRET]);
  if (auth === "missing_configuration") return NextResponse.json({ error: "GoCardless reconciliation worker authentication is not configured" }, { status: 503 });
  if (auth === "unauthorized") return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const admin = adminSupabase();
  const started = Date.now();
  const accounts: Record<GoCardlessAccountKey, { scanned: number; allocated: number; already_allocated: number; excluded: number; unresolved: number; failed: number; remaining: boolean }> = {} as Record<GoCardlessAccountKey, { scanned: number; allocated: number; already_allocated: number; excluded: number; unresolved: number; failed: number; remaining: boolean }>;
  let anyFailure = false;
  for (const account of ["rotherham", "carlton"] as const satisfies readonly GoCardlessAccountKey[]) {
    const metrics: (typeof accounts)[GoCardlessAccountKey] = { scanned: 0, allocated: 0, already_allocated: 0, excluded: 0, unresolved: 0, failed: 0, remaining: false };
    accounts[account] = metrics;
    const token = randomUUID();
    const { data: claim, error: claimError } = await admin.rpc("club_claim_madhouse_reconciliation_page", { p_provider: "gocardless", p_account: account, p_token: token });
    if (claimError) { anyFailure = true; metrics.failed++; console.error("[gocardless-reconciliation] claim failed", { account, stage: "claim", ...safeError(claimError) }); continue; }
    const state = Array.isArray(claim) ? claim[0] : null;
    if (!state?.acquired) continue;
    let cursor: string | null = state.page_cursor ?? null;
    const createdAfter = state.initial_scan_complete ? new Date(Date.now() - 30 * 86400_000).toISOString() : START;
    let nextCursor: string | null = cursor;
    let finished = false;
    try {
      if (readGoCardlessAccountConfig(account).environment !== "live") throw new Error("Configured GoCardless account is not live");
      const page = await retrieveGoCardlessPaymentPage(account, { after: cursor, createdAfter, limit: BATCH_SIZE });
      nextCursor = page.next;
      finished = !page.hasMore;
      const mandateCache = new Map<string, string | null>();
      const customerCache = new Map<string, { email: string | null; name: string | null }>();
      let pageFailed = false;
      for (const payment of page.records) {
        if (Date.now() - started > DEADLINE_MS) { metrics.remaining = true; nextCursor = cursor; finished = false; break; }
        metrics.scanned++;
        try {
          if (!payment.id || !payment.mandateId || !payment.amountMinor || !payment.currency || !payment.chargeDate) { metrics.excluded++; continue; }
          let mandateCustomer = mandateCache.get(payment.mandateId);
          if (mandateCustomer === undefined) {
            const mandate = await retrieveGoCardlessMandate(payment.mandateId, undefined, account);
            mandateCustomer = mandate.links?.customer ?? null;
            mandateCache.set(payment.mandateId, mandateCustomer);
          }
          const identity = resolveMandateOwnedCustomer(payment.customerId, mandateCustomer);
          if (identity.conflict || !identity.customerId) { metrics.unresolved++; continue; }
          const customerId = identity.customerId;
          let customer = customerCache.get(customerId);
          if (!customer) {
            const providerCustomer = await retrieveGoCardlessCustomer(customerId, undefined, account);
            if (providerCustomer.id !== customerId) throw new Error("Provider customer reference mismatch");
            const name = [providerCustomer.given_name, providerCustomer.family_name].filter((part): part is string => Boolean(part?.trim())).join(" ");
            customer = { email: providerCustomer.email?.trim().toLowerCase() || null, name: name || null };
            customerCache.set(customerId, customer);
          }
          const { data, error } = await admin.rpc("club_reconcile_gocardless_legacy_payment_v2", {
            p_account_key: account, p_provider_payment_reference: payment.id, p_provider_customer_reference: customerId,
            p_provider_mandate_reference: payment.mandateId, p_provider_status: payment.status, p_amount_minor: payment.amountMinor,
            p_currency: payment.currency, p_charge_date: payment.chargeDate,
            p_provider_updated_at: payment.updatedAt ?? payment.createdAt,
            p_mandate_customer_reference: mandateCustomer, p_customer_email: customer.email, p_customer_name: customer.name,
          });
          if (error) throw error;
          const result = data as Result | null;
          if (result?.already_allocated) metrics.already_allocated++;
          else if (result?.allocated) metrics.allocated++;
          else if (result?.reason && reviewReasons.has(result.reason)) metrics.unresolved++;
          else metrics.excluded++;
        } catch (error) { metrics.failed++; pageFailed = true; anyFailure = true; console.error("[gocardless-reconciliation] payment failed", { account, stage: "payment_reconcile", ...safeError(error) }); }
      }
      ({ cursor: nextCursor, complete: finished } = checkpointPaymentPage({ currentCursor: cursor, nextCursor, hasMore: page.hasMore, paymentFailed: pageFailed }));
      const { error } = await admin.rpc("club_finish_madhouse_reconciliation_page", { p_provider: "gocardless", p_account: account, p_token: token, p_next_cursor: nextCursor, p_page_complete: finished });
      if (error) { anyFailure = true; console.error("[gocardless-reconciliation] checkpoint failed", { account, stage: "checkpoint", ...safeError(error) }); }
      metrics.remaining ||= !finished;
    } catch (error) {
      anyFailure = true; metrics.failed++;
      console.error("[gocardless-reconciliation] account page failed", { account, stage: "provider_page", ...safeError(error) });
      await admin.rpc("club_finish_madhouse_reconciliation_page", { p_provider: "gocardless", p_account: account, p_token: token, p_next_cursor: cursor, p_page_complete: false });
    }
  }
  console.info("[gocardless-reconciliation] run complete", { accounts, failed_any: anyFailure, elapsed_ms: Date.now() - started });
  return NextResponse.json({ accounts, remaining: Object.values(accounts).some(row => row.remaining), failed: anyFailure });
}
