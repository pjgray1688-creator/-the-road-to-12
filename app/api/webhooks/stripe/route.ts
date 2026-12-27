import { NextRequest, NextResponse } from "next/server";
import { verifyStripeSignature } from "@/lib/join-provider-crypto";
import { stripeMembershipEvent } from "@/lib/join-provider-events";
import { retrieveStripeCharge, retrieveStripeInvoice } from "@/lib/stripe-join-provider";
import { adminSupabase } from "@/lib/supabase-admin";
import { readStripeMerchantConfig } from "@/lib/stripe-merchant";
import { MADHOUSE_ORGANISATION_ID, reconcileControlledStripeLiveTestWebhook } from "@/lib/stripe-live-test";
import { existingMemberStripeEventPayload, existingMemberStripeSetupStatusEvent } from "@/lib/stripe-existing-member-events";
import { retrieveExistingMemberStripePaymentMethod } from "@/lib/stripe-join-provider";
import { isExternallyManagedStripePayment } from "@/lib/stripe-external-origin";
import { nudgeNotificationWorker } from "@/lib/notification-nudge";
import { queueMadhouseCoupleInvitation } from "@/lib/madhouse-couple-invitation";

export const runtime = "nodejs";

type StripeEvent = { id: string; type: string; created: number; livemode: boolean; account?: string; data: { object: { id: string; [key: string]: unknown } } };

export async function POST(request: NextRequest) {
  const body = await request.text();
  let config;
  try { config = readStripeMerchantConfig("madhouse_franchise"); }
  catch { return NextResponse.json({ error: "Madhouse Franchise Stripe webhook is not configured" }, { status: 503 }); }
  if (!verifyStripeSignature(body, request.headers.get("stripe-signature"), config.webhookSecret)) {
    console.warn("[stripe-webhook] test delivery signature verification failed", { merchant: config.entity, bodyBytes: Buffer.byteLength(body) });
    return NextResponse.json({ error: "Invalid signature" }, { status: 400 });
  }
  let event: StripeEvent;
  try { event = JSON.parse(body) as StripeEvent; } catch { return NextResponse.json({ error: "Invalid payload" }, { status: 400 }); }
  console.info("[stripe-webhook] signed event received", { merchant: config.entity, eventId: event.id, eventType: event.type, livemode: event.livemode, accountId: event.account ?? config.accountId });
  if (event.livemode !== (config.mode === "live")) {
    console.warn("[stripe-webhook] event mode mismatch", { merchant: config.entity, eventId: event.id, livemode: event.livemode, configuredMode: config.mode });
    return NextResponse.json({ error: "Stripe event mode does not match this deployment" }, { status: 400 });
  }
  if (event.account && event.account !== config.accountId) {
    console.warn("[stripe-webhook] event account mismatch", { merchant: config.entity, eventId: event.id, observedAccountId: event.account, configuredAccountId: config.accountId });
    return NextResponse.json({ error: "Stripe event is from the wrong merchant account" }, { status: 400 });
  }
  const controlled = await reconcileControlledStripeLiveTestWebhook(event as unknown as Parameters<typeof reconcileControlledStripeLiveTestWebhook>[0], "madhouse_franchise", config.accountId);
  if (controlled.handled) return new NextResponse(null, { status: controlled.status });
  const invoice = event.data.object as Record<string, unknown>;
  if (event.type === "invoice.payment_succeeded" && invoice.status === "paid" && invoice.paid === true
      && invoice.billing_reason === "subscription_cycle") {
    const id = (value: unknown) => typeof value === "string" ? value
      : value && typeof value === "object" && "id" in value ? String((value as { id: unknown }).id) : null;
    const invoiceId = typeof invoice.id === "string" ? invoice.id : null;
    const subscriptionId = id(invoice.subscription);
    const customerId = id(invoice.customer);
    const paidAmount = Number.isSafeInteger(invoice.amount_paid) && Number(invoice.amount_paid) > 0 ? Number(invoice.amount_paid) : null;
    const currency = typeof invoice.currency === "string" ? invoice.currency.toUpperCase() : null;
    const start = Number.isSafeInteger(invoice.period_start) ? Number(invoice.period_start) : null;
    const end = Number.isSafeInteger(invoice.period_end) ? Number(invoice.period_end) : null;
    if (invoiceId && subscriptionId && customerId && paidAmount && currency === "GBP" && start && end && end > start) {
      const admin = adminSupabase();
      const { data: importedPayment } = await admin.from("club_provider_financial_transactions").select("id")
        .eq("organisation_id", MADHOUSE_ORGANISATION_ID).eq("provider_type", "stripe")
        .eq("provider_account_key", "madhouse_franchise").eq("invoice_reference", invoiceId).maybeSingle();
      if (importedPayment?.id) {
        const { error } = await admin.rpc("club_reconcile_stripe_legacy_membership_webhook", {
          p_provider_event_key: event.id, p_account_key: "madhouse_franchise", p_invoice_reference: invoiceId,
          p_subscription_reference: subscriptionId, p_customer_reference: customerId, p_amount_minor: paidAmount,
          p_currency: currency, p_billing_reason: "subscription_cycle",
          p_coverage_start_at: new Date(start * 1000).toISOString(), p_coverage_end_at: new Date(end * 1000).toISOString(),
        });
        if (error) return NextResponse.json({ error: "Imported recurring membership coverage could not be reconciled" }, { status: 500 });
        return new NextResponse(null, { status: 204 });
      }
    }
  }
  // Existing-member payment actions are reconciled only from Stripe's signed,
  // merchant-account-scoped events. Browser return URLs never grant authority.
  const existingMemberEvent = existingMemberStripeEventPayload(event, config.accountId);
  if (existingMemberEvent?.ignore) return new NextResponse(null, { status: 204 });
  const setupStatusEvent = existingMemberStripeSetupStatusEvent(event, config.accountId);
  if (setupStatusEvent) {
    try {
      const { error } = await adminSupabase().rpc("club_record_existing_member_stripe_setup_expiry", setupStatusEvent);
      if (error) throw error;
      return new NextResponse(null, { status: 204 });
    } catch {
      console.error("[stripe-webhook] signed existing-member setup status could not be recorded", { eventId: event.id, eventType: event.type });
      return NextResponse.json({ error: "Stripe card setup status could not be recorded" }, { status: 500 });
    }
  }
  if (existingMemberEvent) {
    try {
      if (event.type === "setup_intent.succeeded") {
        const paymentMethodId = existingMemberEvent.rpc.p_payment_method_id;
        const customerId = existingMemberEvent.rpc.p_customer_id;
        if (!paymentMethodId || !customerId) throw new Error("Signed setup event is missing its member payment method");
        const paymentMethod = await retrieveExistingMemberStripePaymentMethod(paymentMethodId);
        if (paymentMethod.type !== "card" || paymentMethod.customer !== customerId || !paymentMethod.card
          || !paymentMethod.card.brand || !paymentMethod.card.last4 || !paymentMethod.card.exp_month || !paymentMethod.card.exp_year) {
          throw new Error("Stripe payment method does not match the signed member setup");
        }
        const { error: detailError } = await adminSupabase().rpc("club_store_existing_member_stripe_payment_method_details", {
          p_flow_id: existingMemberEvent.rpc.p_flow_id,
          p_stripe_event_id: event.id,
          p_stripe_account_id: config.accountId,
          p_customer_id: customerId,
          p_setup_intent_id: existingMemberEvent.rpc.p_setup_intent_id,
          p_payment_method_id: paymentMethod.id,
          p_payment_method_type: paymentMethod.type,
          p_card_brand: paymentMethod.card.brand,
          p_card_last4: paymentMethod.card.last4,
          p_card_exp_month: paymentMethod.card.exp_month,
          p_card_exp_year: paymentMethod.card.exp_year,
        });
        if (detailError) throw detailError;
      }
      const { error } = await adminSupabase().rpc("club_record_existing_member_stripe_event", existingMemberEvent.rpc);
      if (error) throw error;
      return new NextResponse(null, { status: 204 });
    } catch {
      console.error("[stripe-webhook] signed existing-member event could not be recorded", { eventId: event.id, eventType: event.type });
      return NextResponse.json({ error: "Stripe membership payment event could not be recorded" }, { status: 500 });
    }
  }
  // Club Manager's Connect collections are initiated and owned by that
  // system. Classify signed events durably without changing R12 state.
  if (isExternallyManagedStripePayment(event)) {
    const object = event.data.object as Record<string, unknown>;
    if (event.type === "payment_intent.succeeded") {
      const customerId = typeof object.customer === "string" ? object.customer : object.customer && typeof object.customer === "object" && "id" in object.customer ? String((object.customer as { id: unknown }).id) : null;
      const chargeId = typeof object.latest_charge === "string" ? object.latest_charge : object.latest_charge && typeof object.latest_charge === "object" && "id" in object.latest_charge ? String((object.latest_charge as { id: unknown }).id) : null;
      const amountReceived = Number.isSafeInteger(object.amount_received) ? Number(object.amount_received) : null;
      const currency = typeof object.currency === "string" ? object.currency.toUpperCase() : null;
      if (typeof object.id !== "string" || !customerId || !chargeId || !amountReceived || currency !== "GBP" || !Number.isSafeInteger(event.created)) {
        return NextResponse.json({ error: "Successful Club Manager payment evidence is incomplete" }, { status: 400 });
      }
      const { error } = await adminSupabase().rpc("club_reconcile_stripe_legacy_payment_intent_v2", {
        p_provider_event_key: event.id, p_account_key: "madhouse_franchise", p_stripe_account_id: config.accountId, p_payment_intent_reference: object.id,
        p_charge_reference: chargeId, p_customer_reference: customerId, p_amount_minor: amountReceived,
        p_currency: currency, p_created_at: new Date(event.created * 1000).toISOString(),
        p_connect_application_id: object.application, p_application_fee_minor: object.application_fee_amount,
      });
      if (error) {
        console.error("Club Manager Stripe renewal reconciliation failed", { eventId: event.id, code: error.code ?? "UNKNOWN" });
        return NextResponse.json({ error: "Legacy Stripe renewal could not be reconciled" }, { status: 500 });
      }
      return new NextResponse(null, { status: 204 });
    }
    const { error } = await adminSupabase().rpc("club_record_stripe_webhook_classification", {
      p_event_id: event.id, p_merchant_entity: "madhouse_franchise", p_processing_context: "franchise_connect",
      p_classification: "external_connect_payment", p_account_id: config.accountId, p_event_type: event.type, p_object_id: object.id,
      p_event_time: new Date(event.created * 1000).toISOString(),
      p_connect_application_id: object.application,
      p_application_fee_minor: object.application_fee_amount,
    });
    if (error) {
      console.error("Externally managed Stripe payment classification failed", { eventId: event.id, eventType: event.type, code: error.code ?? "UNKNOWN" });
      return NextResponse.json({ error: "Externally managed Stripe payment could not be classified" }, { status: 500 });
    }
    return new NextResponse(null, { status: 204 });
  }
  let parsed = stripeMembershipEvent(event as unknown as Parameters<typeof stripeMembershipEvent>[0]);
  if (!parsed) return new NextResponse(null, { status: 204 });
  try {
    // Dispute objects do not carry invoice/subscription metadata. Resolve the
    // signed charge reference through Stripe so recurring reversals can still
    // be matched to their durable joining/billing record.
    if (!parsed.requestId && parsed.chargeId && !parsed.invoiceId) {
      const charge = await retrieveStripeCharge(parsed.chargeId);
      parsed = { ...parsed, invoiceId: charge.invoice, paymentIntentId: parsed.paymentIntentId ?? charge.payment_intent, customerId: parsed.customerId ?? charge.customer };
    }
    if (!parsed.requestId && parsed.invoiceId && !parsed.subscriptionId) {
      const invoice = await retrieveStripeInvoice(parsed.invoiceId);
      const details = invoice.parent?.subscription_details;
      const metadata = [invoice.metadata, invoice.subscription_details?.metadata, details?.metadata]
        .find(value => value?.join_request_id || value?.join_generation);
      const generation = Number(metadata?.join_generation);
      parsed = { ...parsed, requestId: metadata?.join_request_id ?? null,
        generation: Number.isSafeInteger(generation) && generation > 0 ? generation : null,
        subscriptionId: invoice.subscription ?? details?.subscription ?? null, customerId: parsed.customerId ?? invoice.customer };
    }
    if (!parsed.requestId && ["charge_refunded", "dispute_opened", "dispute_closed"].includes(parsed.eventType)) {
      const { error } = await adminSupabase().rpc("club_record_stripe_membership_obligation_reversal", {
        p_provider_event_key: event.id,
        p_event_type: parsed.eventType,
        p_provider_status: parsed.status,
        p_occurred_at: parsed.occurredAt,
        p_provider_references: [parsed.invoiceId, parsed.chargeId, parsed.paymentIntentId].filter((value): value is string => Boolean(value)),
        p_amount_minor: parsed.amountMinor,
      });
      if (error) throw error;
      return new NextResponse(null, { status: 204 });
    }
    if (!parsed.requestId) throw new Error("Stripe event is missing its joining request identity");
    const { error } = await adminSupabase().rpc("club_record_stripe_membership_event_for_account", {
      p_request_id: parsed.requestId, p_attempt_generation: parsed.generation, p_provider_event_key: event.id, p_event_type: parsed.eventType,
      p_occurred_at: parsed.occurredAt, p_session_id: parsed.sessionId, p_payment_intent_id: parsed.paymentIntentId,
      p_customer_id: parsed.customerId, p_subscription_id: parsed.subscriptionId, p_invoice_id: parsed.invoiceId,
      p_charge_id: parsed.chargeId, p_amount_minor: parsed.amountMinor, p_currency: parsed.currency,
      p_status: parsed.status, p_billing_reason: parsed.billingReason, p_period_start: parsed.periodStart, p_period_end: parsed.periodEnd,
      p_merchant_entity: config.entity, p_account_id: config.accountId,
    });
    if (error) throw error;
    const admin = adminSupabase();
    const { error: fulfilmentError } = await admin.rpc("club_activate_verified_stripe_join", {
      p_request_id: parsed.requestId,
    });
    if (fulfilmentError) throw fulfilmentError;
    await queueMadhouseCoupleInvitation(parsed.requestId);
    const { error: financeError } = await admin.rpc("club_record_stripe_join_financial_event", {
      p_request_id: parsed.requestId,
      p_provider_event_key: event.id,
      p_merchant_entity: config.entity,
      p_account_id: config.accountId,
    });
    if (financeError) throw financeError;
    // Membership activation queues its idempotent welcome intent in the
    // database trigger. Nudge the shared outbox worker so delivery is prompt;
    // the daily cron remains the recovery path if this best-effort nudge fails.
    nudgeNotificationWorker();
    return new NextResponse(null, { status: 204 });
  } catch {
    console.error("[stripe-webhook] signed joining event could not be recorded", { eventId: event.id, eventType: event.type });
    return NextResponse.json({ error: "Stripe event could not be recorded" }, { status: 500 });
  }
}
