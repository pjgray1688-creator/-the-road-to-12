import { assertGoCardlessConfiguration, createGoCardlessPayment, GoCardlessRequestError } from "@/lib/gocardless-join-provider";
import type { GoCardlessAccountKey } from "@/lib/gocardless-account-reconciliation";

export type RecurringCollectionClaim = {
  id: string; arrangement_id: string; membership_id: string; amount_minor: number; currency: string;
  provider_subscription_reference: string; provider_account_key: GoCardlessAccountKey; period_key: string; next_due_at: string;
};

type RpcResult = { data: unknown; error: { message?: string } | null };
type RpcClient = { rpc(name: string, args: Record<string, unknown>): PromiseLike<RpcResult> };
type PaymentCreator = (input: Parameters<typeof createGoCardlessPayment>[0], fetcher?: typeof fetch, account?: GoCardlessAccountKey) => ReturnType<typeof createGoCardlessPayment>;

export function billingWorkerId() { return `billing-${crypto.randomUUID()}`; }

export function goCardlessChargeDate(value: string) {
  if (!value) throw new Error("Verified GoCardless collection date is missing");
  const date = /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(`${value}T12:00:00Z`) : new Date(value);
  if (Number.isNaN(date.getTime())) throw new Error("Verified GoCardless collection date is invalid");
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/London", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(date);
  const get = (type: string) => parts.find(part => part.type === type)?.value;
  const result = `${get("year")}-${get("month")}-${get("day")}`;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(result)) throw new Error("Verified GoCardless collection date is invalid");
  return result;
}

export async function runGoCardlessCollections(client: RpcClient, createPayment: PaymentCreator = createGoCardlessPayment, workerId = billingWorkerId()) {
  if (process.env.R12_GOCARDLESS_COLLECTIONS_ENABLED !== "true") {
    return { enabled: false as const, claimed: 0, created: 0, resumable: 0, failed: 0, scheduleMismatch: 0 };
  }
  assertGoCardlessConfiguration("carlton");
  assertGoCardlessConfiguration("rotherham");
  const claimed = await client.rpc("club_claim_due_gocardless_collections", { p_limit: 25, p_worker_id: workerId, p_claim_ttl_seconds: 900 });
  if (claimed.error) throw new Error(claimed.error.message || "Due collections could not be claimed");
  const rows = Array.isArray(claimed.data) ? claimed.data as RecurringCollectionClaim[] : [];
  const summary = { enabled: true as const, claimed: rows.length, created: 0, resumable: 0, failed: 0, scheduleMismatch: 0 };
  for (const row of rows) {
    try {
      const authorization = await client.rpc("club_authorize_gocardless_collection_submission", {
        p_obligation_id: row.id, p_worker_id: workerId,
      });
      if (authorization.error) throw new Error(authorization.error.message || "Collection authority could not be rechecked");
      const authorizationResult = authorization.data as { authorized?: boolean } | null;
      if (authorizationResult?.authorized !== true) {
        summary.resumable++;
        continue;
      }
      const chargeDate = goCardlessChargeDate(row.next_due_at);
      const payment = await createPayment({
        obligationId: row.id, arrangementId: row.arrangement_id, mandateId: row.provider_subscription_reference,
        amountMinor: row.amount_minor, currency: row.currency, description: `R12 membership ${row.period_key}`,
        chargeDate,
      }, fetch, row.provider_account_key);
      if (!payment.id?.startsWith("PM") || payment.amount !== row.amount_minor || payment.currency !== row.currency) throw new Error("GoCardless returned an invalid payment");
      const stored = await client.rpc("club_store_gocardless_collection", {
        p_obligation_id: row.id, p_worker_id: workerId, p_provider_payment_id: payment.id,
        p_provider_status: payment.status, p_charge_date: payment.charge_date ?? null,
      });
      if (stored.error) throw new Error(stored.error.message || "Collection response could not be stored");
      summary.created++;
      if (payment.charge_date !== chargeDate) {
        const flagged = await client.rpc("club_flag_gocardless_charge_date_mismatch", {
          p_obligation_id: row.id, p_requested_charge_date: chargeDate, p_provider_charge_date: payment.charge_date ?? null,
        });
        if (flagged.error) throw new Error(flagged.error.message || "Provider collection date discrepancy could not be recorded");
        summary.scheduleMismatch++;
      }
    } catch (error) {
      const retryable = error instanceof GoCardlessRequestError ? error.retryable : true;
      if (retryable) { summary.resumable++; continue; }
      summary.failed++;
      const failed = await client.rpc("club_fail_gocardless_collection_attempt", {
        p_obligation_id: row.id, p_worker_id: workerId, p_failure_reason: error instanceof Error ? error.message.slice(0, 300) : "Provider rejected collection",
      });
      if (failed.error) throw new Error(failed.error.message || "Collection failure could not be recorded");
    }
  }
  return summary;
}

export type GoCardlessWebhookEvent = { id: string; created_at: string; resource_type: string; action: string; details?: { cause?: string; description?: string; will_attempt_retry?: boolean }; links?: { payment?: string; mandate?: string; customer?: string; subscription?: string } };

// Provider dashboard test payloads use synthetic references (for example
// index_ID_123). They may be observed for diagnostics, but can never identify
// a real R12 billing obligation.
export function isGoCardlessPaymentReference(value: string): boolean {
  return /^PM[A-Za-z0-9]+$/.test(value);
}

export function isSyntheticGoCardlessPaymentEvent(event: GoCardlessWebhookEvent): boolean {
  return event.resource_type === "payments" && typeof event.links?.payment === "string"
    && !isGoCardlessPaymentReference(event.links.payment);
}

export function goCardlessPaymentEvent(event: GoCardlessWebhookEvent) {
  const reference = event.links?.payment;
  if (event.resource_type !== "payments" || !reference) return null;
  const mapping: Record<string, string> = {
    created: "created", submitted: "submitted", confirmed: "confirmed", paid_out: "paid_out",
    failed: "failed", cancelled: "cancelled", charged_back: "charged_back", retry_scheduled: "retry_scheduled",
    resubmission_requested: "retry_scheduled", customer_approval_granted: "submitted",
    chargeback_cancelled: "confirmed", late_failure_settled: "confirmed",
  };
  const status = mapping[event.action];
  if (!status) return null;
  return { reference, status, occurredAt: event.created_at, failureReason: event.details?.description ?? event.details?.cause ?? null, retryExpected: event.details?.will_attempt_retry ?? ["retry_scheduled", "resubmission_requested"].includes(event.action) };
}

export function goCardlessMandateEvent(event: GoCardlessWebhookEvent) {
  const reference = event.links?.mandate;
  if (event.resource_type !== "mandates" || !reference || !["active", "failed", "cancelled", "expired", "replaced"].includes(event.action)) return null;
  return { reference, status: event.action, occurredAt: event.created_at };
}
