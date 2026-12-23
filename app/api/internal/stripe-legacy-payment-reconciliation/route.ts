import { NextRequest, NextResponse } from "next/server";
import { adminSupabase } from "@/lib/supabase-admin";
import { verifyInternalWorkerAuth } from "@/lib/internal-worker-auth";
import { readStripeMerchantConfig, stripeMerchantRequest, verifyStripeMerchantAccount, type StripeMerchantEntity } from "@/lib/stripe-merchant";

export const runtime = "nodejs";
export const maxDuration = 300;

type Ref = string | { id: string } | null;
type Intent = {
  id: string; status: string; amount_received?: number; currency?: string; created?: number;
  customer?: Ref; latest_charge?: Ref; application?: Ref; application_fee_amount?: number;
  metadata?: Record<string, string>;
};
type Page = { data: Intent[]; has_more: boolean };
const idOf = (value: Ref | undefined) => typeof value === "string" ? value : value?.id ?? null;
const accounts: StripeMerchantEntity[] = ["madhouse_franchise", "madhouse_products_services"];
const cutoff = Math.floor(Date.parse("2026-12-01T00:00:00Z") / 1000);

export async function GET(request: NextRequest) {
  const auth = verifyInternalWorkerAuth(request, [process.env.CRON_SECRET]);
  if (auth === "missing_configuration") return NextResponse.json({ error: "Stripe reconciliation worker authentication is not configured" }, { status: 503 });
  if (auth === "unauthorized") return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const admin = adminSupabase();
  const result = { scanned: 0, eligible: 0, reconciled: 0, needs_review: 0, excluded: 0, accounts: [] as string[] };
  try {
    for (const account of accounts) {
      await verifyStripeMerchantAccount(account);
      const stripeAccountId = readStripeMerchantConfig(account).accountId;
      result.accounts.push(account);
      let cursor: string | null = null;
      do {
        const query = new URLSearchParams({ limit: "100", "created[gte]": String(cutoff) });
        if (cursor) query.set("starting_after", cursor);
        const page = await stripeMerchantRequest<Page>(account, `/payment_intents?${query.toString()}`);
        if (!Array.isArray(page.data) || typeof page.has_more !== "boolean") throw new Error("stripe_invalid_list_response");
        if (page.has_more && page.data.length === 0) throw new Error("stripe_invalid_cursor_response");
        for (const intent of page.data) {
          result.scanned += 1;
          const app = idOf(intent.application);
          const customer = idOf(intent.customer);
          const charge = idOf(intent.latest_charge);
          const fee = intent.application_fee_amount;
          if (intent.status !== "succeeded" || !intent.id || !customer || !charge || !app?.startsWith("ca_")
            || !Number.isSafeInteger(fee) || (fee ?? 0) <= 0 || !Number.isSafeInteger(intent.amount_received)
            || (intent.amount_received ?? 0) <= 0 || intent.currency?.toUpperCase() !== "GBP" || !Number.isSafeInteger(intent.created)) {
            continue;
          }
          // R12 initiated transactions are handled by their existing payment
          // flows. The database RPC performs a second source-of-truth check.
          const metadata = intent.metadata ?? {};
          if (metadata.payment_attempt_id || metadata.join_request_id || metadata.glow_purchase_id || metadata.balance_topup_id) {
            result.excluded += 1; continue;
          }
          result.eligible += 1;
          const { data, error } = await admin.rpc("club_reconcile_stripe_legacy_payment_intent_v2", {
            p_provider_event_key: `recovery:${account}:${intent.id}`, p_account_key: account,
            p_stripe_account_id: stripeAccountId,
            p_payment_intent_reference: intent.id, p_charge_reference: charge, p_customer_reference: customer,
            p_amount_minor: intent.amount_received, p_currency: intent.currency.toUpperCase(),
            p_created_at: new Date(intent.created! * 1000).toISOString(), p_connect_application_id: app,
            p_application_fee_minor: fee,
          });
          if (error) throw error;
          if (data?.allocated) result.reconciled += 1;
          else if (["no_verified_membership_match", "multiple_memberships_need_manager_match", "verified_contract_period_unavailable"].includes(data?.reason)) result.needs_review += 1;
          else result.excluded += 1;
        }
        cursor = page.has_more ? page.data.at(-1)?.id ?? null : null;
        if (page.has_more && !cursor) throw new Error("stripe_invalid_cursor_response");
      } while (cursor);
    }
    return NextResponse.json(result);
  } catch (error) {
    console.error("[stripe-legacy-payment-reconciliation] run failed", { code: (error as { code?: unknown } | null)?.code ?? "UNKNOWN" });
    return NextResponse.json({ error: "Stripe legacy payment reconciliation failed; the next scheduled run will retry." }, { status: 500 });
  }
}
