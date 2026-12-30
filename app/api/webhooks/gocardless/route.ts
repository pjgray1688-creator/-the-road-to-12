import { NextRequest, NextResponse } from "next/server";
import { verifyGoCardlessSignature } from "@/lib/join-provider-crypto";
import { goCardlessJoinEvent } from "@/lib/join-provider-events";
import { goCardlessMandateEvent, goCardlessPaymentEvent, isGoCardlessPaymentReference, isSyntheticGoCardlessPaymentEvent, type GoCardlessWebhookEvent } from "@/lib/gocardless-recurring";
import { identifyGoCardlessWebhookAccount } from "@/lib/gocardless-account-webhooks";
import { adminSupabase } from "@/lib/supabase-admin";
import { MADHOUSE_ORGANISATION_ID } from "@/lib/stripe-live-test";
import { retrieveGoCardlessMandate, retrieveGoCardlessPayment } from "@/lib/gocardless-join-provider";
import { queueMadhouseCoupleInvitation } from "@/lib/madhouse-couple-invitation";
import { verifiedGoCardlessRetryDate } from "@/lib/madhouse-joining-safety";

export const runtime = "nodejs";

type AccountWebhookEvent = GoCardlessWebhookEvent & {
  links?: GoCardlessWebhookEvent["links"] & { customer?: string; subscription?: string };
  amount?: number;
  currency?: string;
  charge_date?: string;
};
const resourceTypes = new Set(["payments", "mandates", "subscriptions", "customers"]);
const amountMinor = (value: unknown) => typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
const safeSqlState = (error: unknown) => {
  const value = error as { code?: unknown; cause?: { code?: unknown } } | null;
  const code = value?.code ?? value?.cause?.code;
  return typeof code === "string" && (/^[0-9A-Z]{5}$/.test(code) || /^PGRST[0-9]{3}$/.test(code)) ? code : "UNKNOWN";
};
const safeTransportCode = (error: unknown) => {
  const causeCode = (error as { cause?: { code?: unknown } } | null)?.cause?.code;
  return typeof causeCode === "string" && /^[A-Z0-9_]{2,32}$/.test(causeCode) ? causeCode : undefined;
};

async function accountOwnsArrangement(admin: ReturnType<typeof adminSupabase>, account: "carlton" | "rotherham", mandateId: string) {
  const { data, error } = await admin.from("club_membership_billing_arrangements")
    .select("id").eq("organisation_id", MADHOUSE_ORGANISATION_ID).eq("provider_type", "gocardless")
    .eq("provider_subscription_reference", mandateId).eq("provider_account_key", account).maybeSingle();
  if (error) throw error;
  return !!data;
}

async function accountOwnsPayment(admin: ReturnType<typeof adminSupabase>, account: "carlton" | "rotherham", paymentId: string) {
  const { data, error } = await admin.from("club_membership_billing_obligations")
    .select("id").eq("organisation_id", MADHOUSE_ORGANISATION_ID).eq("provider_type", "gocardless")
    .eq("provider_payment_reference", paymentId).eq("provider_account_key", account).maybeSingle();
  if (error) throw error;
  if (data) return true;
  const { data: unassigned, error: unassignedError } = await admin.from("club_membership_billing_obligations")
    .select("id").eq("organisation_id", MADHOUSE_ORGANISATION_ID).eq("provider_type", "gocardless")
    .eq("provider_payment_reference", paymentId).is("provider_account_key", null).maybeSingle();
  if (unassignedError) throw unassignedError;
  if (!unassigned) return false;
  // Legacy obligation materialization omitted provider_account_key. The signed
  // event has already been recorded and synced to the provider ledger above;
  // let SQL bind only when all account-scoped identity and payment evidence
  // uniquely match, then process the same signed lifecycle event.
  const { data: binding, error: bindingError } = await admin.rpc("club_bind_madhouse_gocardless_obligation_account", {
    p_provider_payment_reference: paymentId,
    p_account_key: account,
  });
  if (bindingError) throw bindingError;
  const result = binding && typeof binding === "object" ? binding as Record<string, unknown> : null;
  return result?.bound === true;
}

export async function POST(request: NextRequest) {
  const body = await request.text();
  const signature = request.headers.get("webhook-signature");
  const account = identifyGoCardlessWebhookAccount(body, signature);
  // Keep the previously configured endpoint operational during account-secret
  // rollout. The legacy secret path performs only the established lifecycle
  // reconciliation and does not attribute events to either new account.
  const accountSecretsConfigured = ["GOCARDLESS_CARLTON_WEBHOOK_SECRET", "GOCARDLESS_ROTHERHAM_WEBHOOK_SECRET"]
    .some(name => !!process.env[name]?.trim());
  const legacySecret = process.env.GOCARDLESS_WEBHOOK_SECRET;
  const legacyVerified = !account && !accountSecretsConfigured && !!legacySecret && verifyGoCardlessSignature(body, signature, legacySecret);
  if (!account && !legacyVerified) {
    console.warn("GoCardless webhook rejected", {
      reason: signature ? "signature_unmatched" : "signature_missing",
      accountSecretsConfigured,
      legacySecretConfigured: !!legacySecret?.trim(),
      bodyBytes: Buffer.byteLength(body, "utf8"),
    });
    return NextResponse.json({ error: "GoCardless account signature is missing or invalid" }, { status: 400 });
  }

  let events: AccountWebhookEvent[];
  try {
    const value = JSON.parse(body) as { events?: AccountWebhookEvent[] };
    events = Array.isArray(value.events) ? value.events : [];
  } catch {
    console.warn("GoCardless webhook rejected", { reason: "payload_invalid", bodyBytes: Buffer.byteLength(body, "utf8") });
    return NextResponse.json({ error: "Invalid payload" }, { status: 400 });
  }

  let stage = "admin_client";
  let eventResourceType: string | undefined;
  let eventAction: string | undefined;
  try {
    const admin = adminSupabase();
    for (const event of events) {
      if (!event || typeof event.id !== "string" || typeof event.created_at !== "string" || !Number.isFinite(Date.parse(event.created_at))) continue;
      const resourceType = event.resource_type;
      eventResourceType = resourceTypes.has(resourceType) ? resourceType : "other";
      eventAction = typeof event.action === "string" && /^[a-z_]{1,48}$/.test(event.action) ? event.action : "other";
      // GoCardless dashboard test payments use synthetic references rather
      // than provider PM IDs. Once the account-specific signature is verified,
      // acknowledge these without touching billing or the event ledger.
      if (account && isSyntheticGoCardlessPaymentEvent(event)) continue;
      if (account && resourceTypes.has(resourceType)) {
        const resourceId = resourceType === "payments" ? event.links?.payment
          : resourceType === "mandates" ? event.links?.mandate
            : resourceType === "subscriptions" ? event.links?.subscription
              : event.links?.customer;
        if (resourceId) {
          const payment = goCardlessPaymentEvent(event);
          const mandate = goCardlessMandateEvent(event);
          stage = "event_observation";
          const { error } = await admin.rpc("club_record_gocardless_account_event", {
            p_organisation_id: MADHOUSE_ORGANISATION_ID,
            p_account_key: account,
            p_event_id: event.id,
            p_resource_type: resourceType,
            p_action: event.action,
            p_resource_id: resourceId,
            p_customer_id: event.links?.customer ?? null,
            p_mandate_id: event.links?.mandate ?? null,
            p_subscription_id: event.links?.subscription ?? null,
            p_provider_status: payment?.status ?? mandate?.status ?? event.action,
            p_amount_minor: amountMinor(event.amount),
            p_currency: typeof event.currency === "string" ? event.currency.toUpperCase() : null,
            p_charge_date: typeof event.charge_date === "string" ? event.charge_date : null,
            p_occurred_at: event.created_at,
          });
          if (error) throw error;
        }
      }

      // Preserve the existing signed provider lifecycle. Account observations
      // are an additional audit trail; they do not replace membership/payment
      // reconciliation or create new provider resources.
      const payment = goCardlessPaymentEvent(event);
      if (payment) {
        // Signed GoCardless dashboard test events deliberately contain
        // synthetic IDs such as index_ID_123. Record the observation above,
        // then acknowledge them without looking up or reconciling a payment.
        if (!isGoCardlessPaymentReference(payment.reference)) continue;
        const ownedByR12 = account ? await accountOwnsPayment(admin, account, payment.reference) : false;
        if (ownedByR12) {
          stage = "payment_lifecycle_reconciliation";
          const { error } = await admin.rpc("club_reconcile_gocardless_collection_event", {
            p_provider_event_key: event.id, p_provider_payment_id: payment.reference, p_provider_status: payment.status,
            p_occurred_at: payment.occurredAt, p_failure_reason: payment.failureReason, p_retry_expected: payment.retryExpected,
          });
          if (error) throw error;
        }
        // An account-signed payment can be a Club Manager legacy payment
        // without an R12 obligation. Reconcile it through the shared financial
        // ledger path in either case; this never creates a provider resource.
        if (account) {
          const mandateReference = event.links?.mandate;
          if (!mandateReference) continue;
          const mandate = await retrieveGoCardlessMandate(mandateReference, undefined, account);
          if (mandate.id !== mandateReference) throw new Error("GoCardless mandate retrieval did not match the signed event");
          const { error: coverageError } = await admin.rpc("club_reconcile_gocardless_legacy_payment_v2", {
            p_provider_event_key: event.id,
            p_mandate_customer_reference: mandate.links?.customer ?? null,
          });
          if (coverageError) throw coverageError;
          if (account && payment.status === "retry_scheduled") {
            stage = "verified_retry_schedule_lookup";
            const currentPayment = await retrieveGoCardlessPayment(payment.reference, undefined, account);
            const currentMandateId = currentPayment.links?.mandate;
            if (!currentMandateId) throw new Error("Verified GoCardless retry date is unavailable");
            const retryMandate = await retrieveGoCardlessMandate(currentMandateId, undefined, account);
            if (!verifiedGoCardlessRetryDate({
              eventRetryScheduled: true, paymentId: payment.reference, currentPaymentId: currentPayment.id,
              mandateId: currentMandateId, currentMandateId: retryMandate.id, mandateStatus: retryMandate.status,
              chargeDate: currentPayment.charge_date,
            })) {
              throw new Error("Verified GoCardless retry date is unavailable");
            }
            const { error: retryDateError } = await admin.rpc("club_record_madhouse_verified_legacy_gocardless_retry_date", {
              p_account_key: account,
              p_payment_reference: payment.reference,
              p_mandate_reference: currentMandateId,
              p_scheduled_charge_date: currentPayment.charge_date,
            });
            if (retryDateError) throw retryDateError;
            const { error: retryError } = await admin.rpc("club_record_madhouse_gocardless_retry_schedule", {
              p_provider_event_key: event.id, p_payment_reference: payment.reference, p_account_key: account,
              p_mandate_reference: currentMandateId, p_scheduled_charge_date: currentPayment.charge_date,
            });
            if (retryError) throw retryError;
          }
          if (new Set([
            "created", "pending_customer_approval", "pending_submission", "submitted", "confirmed", "failed",
            "resubmission_requested", "retry_scheduled",
          ]).has(payment.status)) {
            stage = "verified_legacy_pending_access_refresh";
            const { error: pendingAccessError } = await admin.rpc("club_refresh_madhouse_legacy_gocardless_pending_access", {
              p_account_key: account,
              p_payment_reference: payment.reference,
            });
            if (pendingAccessError) throw pendingAccessError;
          }
        }
        continue;
      }
      const mandate = goCardlessMandateEvent(event);
      if (!mandate) continue;
      const parsed = goCardlessJoinEvent(event);
      if (parsed) {
        stage = "join_request_reference_lookup";
        const findReference = (column: "gocardless_redirect_flow_id" | "gocardless_mandate_id") => {
          let query = admin.from("club_membership_join_requests").select("id")
            .eq("organisation_id", MADHOUSE_ORGANISATION_ID).eq(column, parsed.reference);
          if (account) query = query.eq("gocardless_account_key", account);
          return query.maybeSingle();
        };
        const [flowMatch, mandateMatch] = await Promise.all([
          findReference("gocardless_redirect_flow_id"), findReference("gocardless_mandate_id"),
        ]);
        if (flowMatch.error) throw flowMatch.error;
        if (mandateMatch.error) throw mandateMatch.error;
        const requestIds = [...new Set([flowMatch.data?.id, mandateMatch.data?.id].filter((id): id is string => Boolean(id)))];
        if (requestIds.length > 1) throw new Error("GoCardless join reference matched multiple requests");
        const joinRequestId = requestIds[0];
        if (joinRequestId) {
          stage = "join_request_event_record";
          const { error } = await admin.rpc("club_record_join_provider_event", {
            p_request_id: joinRequestId, p_provider_type: "gocardless", p_provider_event_key: event.id, p_event_type: parsed.eventType,
            p_amount_minor: null, p_provider_reference: parsed.reference, p_occurred_at: parsed.occurredAt,
          });
          if (error) throw error;
          await queueMadhouseCoupleInvitation(joinRequestId);
        }
      }
      if (account) {
        stage = "mandate_account_reference_lookup";
        if (!(await accountOwnsArrangement(admin, account, mandate.reference))) continue;
      }
      stage = "mandate_lifecycle_reconciliation";
      const recurring = await admin.rpc("club_reconcile_gocardless_mandate_event", {
        p_provider_event_key: event.id, p_mandate_id: mandate.reference, p_provider_status: mandate.status, p_occurred_at: mandate.occurredAt,
      });
      if (recurring.error) throw recurring.error;
      if (account && mandate.status !== "active") {
        const { error: retryGraceError } = await admin.rpc("club_revoke_madhouse_gocardless_retry_grace", {
          p_account_key: account, p_mandate_reference: mandate.reference,
        });
        if (retryGraceError) throw retryGraceError;
      }
    }
    return new NextResponse(null, { status: 204 });
  } catch (error) {
    console.error("GoCardless webhook reconciliation failed", {
      account: account ?? "legacy",
      stage,
      code: safeSqlState(error),
      errorName: error instanceof Error && /^[A-Za-z]+Error$/.test(error.name) ? error.name : "UnknownError",
      transportCode: safeTransportCode(error),
      resourceType: eventResourceType,
      action: eventAction,
    });
    return NextResponse.json({ error: "GoCardless events could not be recorded" }, { status: 500 });
  }
}
