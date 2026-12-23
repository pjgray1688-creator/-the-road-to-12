import { NextRequest, NextResponse } from "next/server";
import { adminSupabase } from "@/lib/supabase-admin";
import { verifyInternalWorkerAuth } from "@/lib/internal-worker-auth";
import { readGoCardlessAccountConfig, retrieveGoCardlessAccountResources, type GoCardlessAccountKey } from "@/lib/gocardless-account-reconciliation";

export const runtime = "nodejs";
export const maxDuration = 300;

export async function GET(request: NextRequest) {
  const auth = verifyInternalWorkerAuth(request, [process.env.CRON_SECRET]);
  if (auth === "missing_configuration") return NextResponse.json({ error: "GoCardless reconciliation worker authentication is not configured" }, { status: 503 });
  if (auth === "unauthorized") return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const result = { scanned: 0, reconciled: 0, needs_review: 0, accounts: [] as string[] };
  try {
    const admin = adminSupabase();
    for (const account of ["rotherham", "carlton"] as const satisfies readonly GoCardlessAccountKey[]) {
      if (readGoCardlessAccountConfig(account).environment !== "live") throw new Error("production_account_not_live");
      const snapshot = await retrieveGoCardlessAccountResources(account);
      result.accounts.push(account);
      const customers = new Map(snapshot.resources.customers.map(customer => [customer.id, customer]));
      const mandates = new Map(snapshot.resources.mandates.map(mandate => [mandate.id, mandate]));
      for (const payment of snapshot.resources.payments) {
        result.scanned += 1;
        const mandate = payment.mandateId ? mandates.get(payment.mandateId) : undefined;
        if (payment.customerResolution === "conflict" || !payment.customerId || !payment.mandateId || mandate?.customerId !== payment.customerId
          || !payment.amountMinor || !payment.currency) {
          result.needs_review += 1;
          continue;
        }
        const customer = customers.get(payment.customerId);
        const providerUpdatedAt = payment.updatedAt ?? payment.createdAt;
        const { data, error } = await admin.rpc("club_reconcile_gocardless_legacy_payment_v2", {
          p_account_key: account,
          p_provider_payment_reference: payment.id,
          p_provider_customer_reference: payment.customerId,
          p_provider_mandate_reference: payment.mandateId,
          p_provider_status: payment.status,
          p_amount_minor: payment.amountMinor,
          p_currency: payment.currency.toUpperCase(),
          p_charge_date: payment.chargeDate,
          p_provider_updated_at: providerUpdatedAt ? new Date(providerUpdatedAt).toISOString() : null,
          p_mandate_customer_reference: mandate.customerId,
          p_customer_email: customer?.email ?? null,
          p_customer_name: customer?.displayName ?? null,
        });
        if (error) throw error;
        if (data?.allocated) result.reconciled += 1;
        else if (["provider_customer_identity_unlinked", "membership_match_not_unique", "payment_date_not_near_billing_boundary", "billing_period_already_covered_or_overlapping"].includes(data?.reason)) result.needs_review += 1;
      }
    }
    return NextResponse.json(result);
  } catch (error) {
    console.error("[gocardless-legacy-payment-reconciliation] run failed", { code: (error as { code?: unknown } | null)?.code ?? "UNKNOWN" });
    return NextResponse.json({ error: "GoCardless legacy reconciliation failed; the next scheduled run will retry." }, { status: 500 });
  }
}
