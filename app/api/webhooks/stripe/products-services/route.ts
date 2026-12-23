import { NextRequest, NextResponse } from "next/server";
import { verifyStripeSignature } from "@/lib/join-provider-crypto";
import { adminSupabase } from "@/lib/supabase-admin";
import { readStripeMerchantConfig } from "@/lib/stripe-merchant";
import { retrieveStripeCommerceCharge, retrieveStripeCommercePaymentIntent } from "@/lib/stripe-commerce-provider";
import { MADHOUSE_ORGANISATION_ID, reconcileControlledStripeLiveTestWebhook } from "@/lib/stripe-live-test";
import { glowZoneOrganisationId } from "@/lib/glow-zone-customer-context";
import { isStripeCheckoutSessionId } from "@/lib/stripe-session-id";
import { shouldClassifyExternalCommercePayment } from "@/lib/stripe-external-origin";

export const runtime = "nodejs";

type StripeObject = Record<string, unknown>;
type StripeEvent = { id: string; type: string; created: number; livemode: boolean; account?: string; data: { object: StripeObject } };
const idOf = (value: unknown) => typeof value === "string" ? value : value && typeof value === "object" && "id" in value ? String((value as { id: unknown }).id) : null;
const amount = (value: unknown) => Number.isSafeInteger(value) && Number(value) >= 0 ? Number(value) : null;

export async function POST(request: NextRequest) {
  const body = await request.text();
  let config;
  try { config = readStripeMerchantConfig("madhouse_products_services"); }
  catch { return NextResponse.json({ error: "Products and Services Stripe webhook is not configured" }, { status: 503 }); }
  if (!verifyStripeSignature(body, request.headers.get("stripe-signature"), config.webhookSecret)) return NextResponse.json({ error: "Invalid signature" }, { status: 400 });
  let event: StripeEvent;
  try { event = JSON.parse(body) as StripeEvent; } catch { return NextResponse.json({ error: "Invalid payload" }, { status: 400 }); }
  if (!event.id || !Number.isSafeInteger(event.created) || !event.data?.object || event.livemode !== (config.mode === "live") || (event.account && event.account !== config.accountId)) {
    return NextResponse.json({ error: "Stripe event is not for this merchant or mode" }, { status: 400 });
  }
  const controlled = await reconcileControlledStripeLiveTestWebhook(event, "madhouse_products_services", config.accountId);
  if (controlled.handled) return new NextResponse(null, { status: controlled.status });
  const object = event.data.object;
  if (event.type === "invoice.payment_succeeded" && object.status === "paid" && object.paid === true
      && object.billing_reason === "subscription_cycle") {
    const invoiceId = typeof object.id === "string" ? object.id : null;
    const subscriptionId = idOf(object.subscription);
    const customerReference = idOf(object.customer);
    const amountPaid = amount(object.amount_paid);
    const currency = typeof object.currency === "string" ? object.currency.toUpperCase() : null;
    const start = typeof object.period_start === "number" && Number.isSafeInteger(object.period_start) ? object.period_start : null;
    const end = typeof object.period_end === "number" && Number.isSafeInteger(object.period_end) ? object.period_end : null;
    if (invoiceId && subscriptionId && customerReference && amountPaid && currency === "GBP" && start && end && end > start) {
      const admin = adminSupabase();
      const { data: importedPayment } = await admin.from("club_provider_financial_transactions").select("id")
        .eq("organisation_id", MADHOUSE_ORGANISATION_ID).eq("provider_type", "stripe")
        .eq("provider_account_key", "madhouse_products_services").eq("invoice_reference", invoiceId).maybeSingle();
      if (importedPayment?.id) {
        const { error } = await admin.rpc("club_reconcile_stripe_legacy_membership_webhook", {
          p_provider_event_key: event.id, p_account_key: "madhouse_products_services", p_invoice_reference: invoiceId,
          p_subscription_reference: subscriptionId, p_customer_reference: customerReference, p_amount_minor: amountPaid,
          p_currency: currency, p_billing_reason: "subscription_cycle",
          p_coverage_start_at: new Date(start * 1000).toISOString(), p_coverage_end_at: new Date(end * 1000).toISOString(),
        });
        if (error) return NextResponse.json({ error: "Imported recurring membership coverage could not be reconciled" }, { status: 500 });
        return new NextResponse(null, { status: 204 });
      }
    }
  }
  let balanceTopupId = typeof (object.metadata as Record<string, unknown> | undefined)?.balance_topup_id === "string"
    ? String((object.metadata as Record<string, unknown>).balance_topup_id) : null;
  if (["charge.refunded","charge.dispute.created","charge.dispute.closed"].includes(event.type) && !balanceTopupId) {
    const chargeId = event.type === "charge.refunded" ? idOf(object.id) : idOf(object.charge);
    if (chargeId) {
      try {
        const charge = await retrieveStripeCommerceCharge(chargeId);
        const intentId = idOf(charge.payment_intent);
        if (intentId) {
          const intent = await retrieveStripeCommercePaymentIntent(intentId);
          if (typeof intent.metadata?.balance_topup_id === "string") balanceTopupId = intent.metadata.balance_topup_id;
        }
      } catch { return NextResponse.json({ error: "Balance top-up reversal could not be verified" }, { status: 500 }); }
    }
  }
  if (balanceTopupId && ["checkout.session.completed","checkout.session.async_payment_succeeded","checkout.session.async_payment_failed","checkout.session.expired","payment_intent.payment_failed","charge.refunded","charge.dispute.created","charge.dispute.closed"].includes(event.type)) {
    const admin=adminSupabase();
    const {data:attempt,error:attemptError}=await admin.from("club_balance_card_topup_attempts").select("id,stripe_account_id,checkout_session_id,payment_intent_id,amount_minor").eq("id",balanceTopupId).maybeSingle();
    if(attemptError||!attempt) return NextResponse.json({error:"Balance top-up attempt could not be matched"},{status:400});
    let eventType="paid"; let eventAmount=amount(object.amount_total ?? object.amount); let refunded=amount(object.amount_refunded);
    let eventSession=typeof object.id==="string"&&object.id.startsWith("cs_")?object.id:null;
    let eventIntent=idOf(object.payment_intent); let eventCurrency=typeof object.currency==="string"?object.currency.toUpperCase():"GBP";
    if(event.type==="checkout.session.expired") eventType="expired";
    else if(event.type==="checkout.session.async_payment_failed"||event.type==="payment_intent.payment_failed") eventType="failed";
    else if((event.type==="checkout.session.completed"||event.type==="checkout.session.async_payment_succeeded")&&object.payment_status!=="paid") eventType="pending";
    else if(event.type==="charge.refunded") eventType="refunded";
    else if(event.type==="charge.dispute.created") eventType="dispute_opened";
    else if(event.type==="charge.dispute.closed") eventType=object.status==="won"?"dispute_won":"dispute_lost";
    if(event.type.startsWith("charge.")) {
      const chargeId=event.type==="charge.refunded"?idOf(object.id):idOf(object.charge);
      if(!chargeId) return NextResponse.json({error:"Stripe charge reference is missing"},{status:400});
      try { const charge=await retrieveStripeCommerceCharge(chargeId); eventAmount=amount(charge.amount); refunded=amount(charge.amount_refunded); eventIntent=idOf(charge.payment_intent); eventCurrency=charge.currency.toUpperCase(); }
      catch { return NextResponse.json({error:"Balance top-up charge could not be verified"},{status:500}); }
      eventSession=typeof attempt.checkout_session_id==="string"?attempt.checkout_session_id:null;
    }
    const {error}=await admin.rpc("club_record_madhouse_balance_card_topup_event",{
      p_attempt_id:attempt.id,p_event_id:event.id,p_event_type:eventType,p_account_id:config.accountId,
      p_session_id:eventSession??attempt.checkout_session_id,p_payment_intent_id:eventIntent??attempt.payment_intent_id,
      p_amount_minor:eventAmount,p_refunded_minor:refunded,p_currency:eventCurrency,
    });
    if(error){console.error("Madhouse Balance card event reconciliation failed",{stripeEventId:event.id,code:error.code??"UNKNOWN"});return NextResponse.json({error:"Balance top-up event could not be recorded"},{status:500});}
    return new NextResponse(null,{status:204});
  }
  let glowPurchaseId = typeof (object.metadata as Record<string, unknown> | undefined)?.glow_purchase_id === "string"
    ? String((object.metadata as Record<string, unknown>).glow_purchase_id) : null;
  if (["charge.refunded", "charge.dispute.created", "charge.dispute.closed"].includes(event.type)) {
    const chargeId = event.type === "charge.refunded" ? typeof object.id === "string" ? object.id : null : idOf(object.charge);
    if (chargeId) {
      try {
        const charge = await retrieveStripeCommerceCharge(chargeId);
        const paymentIntentIdForMetadata = idOf(charge.payment_intent);
        if (paymentIntentIdForMetadata) {
          const intent = await retrieveStripeCommercePaymentIntent(paymentIntentIdForMetadata);
          if (typeof intent.metadata?.glow_purchase_id === "string") glowPurchaseId = intent.metadata.glow_purchase_id;
        }
      } catch { return NextResponse.json({ error: "Stripe refund could not be reconciled" }, { status: 500 }); }
    }
  }
  if (glowPurchaseId && ["checkout.session.completed", "checkout.session.async_payment_succeeded", "checkout.session.async_payment_failed", "checkout.session.expired", "payment_intent.payment_failed", "charge.refunded"].includes(event.type)) {
    const admin = adminSupabase();
    const glowOrganisationId = glowZoneOrganisationId();
    if (!glowOrganisationId) return NextResponse.json({ error: "Glow Zone tenant is not configured" }, { status: 503 });
    const { data: purchase, error: purchaseError } = await admin.from("club_glow_stripe_purchases")
      .select("id,organisation_id,amount_minor,currency,stripe_checkout_session_id,stripe_payment_intent_id,stripe_customer_id")
      .eq("id", glowPurchaseId).eq("organisation_id", glowOrganisationId).maybeSingle();
    if (purchaseError || !purchase) return NextResponse.json({ error: "Glow Zone payment attempt could not be matched" }, { status: 400 });
    let glowIntentId = idOf(object.payment_intent);
    let glowCustomerId = idOf(object.customer);
    let glowAmount = amount(object.amount_total ?? object.amount);
    let glowRefunded = amount(object.amount_refunded);
    let glowCurrency = typeof object.currency === "string" ? object.currency.toUpperCase() : null;
    let glowStatus = typeof object.payment_status === "string" ? object.payment_status : typeof object.status === "string" ? object.status : null;
    let glowEventType: string;
    if (event.type === "charge.refunded") {
      const charge = await retrieveStripeCommerceCharge(typeof object.id === "string" ? object.id : "");
      glowIntentId = idOf(charge.payment_intent);
      glowCustomerId = idOf(charge.customer);
      glowAmount = amount(charge.amount);
      glowRefunded = amount(charge.amount_refunded);
      glowCurrency = typeof charge.currency === "string" ? charge.currency.toUpperCase() : glowCurrency;
      glowStatus = "refunded";
      glowEventType = "charge_refunded";
    } else if (event.type === "checkout.session.expired") glowEventType = "checkout_expired";
    else if (event.type === "payment_intent.payment_failed") glowEventType = "payment_intent_failed";
    else if (event.type === "checkout.session.async_payment_failed") glowEventType = "checkout_failed";
    else glowEventType = "checkout_paid";
    const { error } = await admin.rpc("club_glow_record_stripe_event", {
      p_purchase_id: purchase.id, p_event_id: event.id, p_event_type: glowEventType, p_account_id: config.accountId,
      p_session_id: purchase.stripe_checkout_session_id, p_payment_intent_id: glowIntentId ?? purchase.stripe_payment_intent_id,
      p_customer_id: glowCustomerId ?? purchase.stripe_customer_id,
      p_amount_minor: glowAmount, p_refunded_minor: glowRefunded, p_currency: glowCurrency, p_status: glowStatus,
      p_occurred_at: new Date(event.created * 1000).toISOString(),
    });
    if (error) {
      console.error("Glow Zone Stripe event reconciliation failed", { stripeEventId: event.id, code: error.code ?? "UNKNOWN" });
      return NextResponse.json({ error: "Glow Zone payment could not be reconciled" }, { status: 500 });
    }
    return new NextResponse(null, { status: 204 });
  }
  if (shouldClassifyExternalCommercePayment(event)) {
    if (event.type === "payment_intent.succeeded") {
      const customer = idOf(object.customer);
      const charge = idOf(object.latest_charge);
      const received = amount(object.amount_received);
      const currency = typeof object.currency === "string" ? object.currency.toUpperCase() : null;
      const application = idOf(object.application);
      const fee = amount(object.application_fee_amount);
      if (typeof object.id !== "string" || !customer || !charge || !received || currency !== "GBP" || !application || !fee) {
        return NextResponse.json({ error: "Successful legacy Stripe payment evidence is incomplete" }, { status: 400 });
      }
      const { error } = await adminSupabase().rpc("club_reconcile_stripe_legacy_payment_intent_v2", {
        p_provider_event_key: event.id, p_account_key: "madhouse_products_services", p_stripe_account_id: config.accountId, p_payment_intent_reference: object.id,
        p_charge_reference: charge, p_customer_reference: customer, p_amount_minor: received, p_currency: currency,
        p_created_at: new Date(event.created * 1000).toISOString(), p_connect_application_id: application,
        p_application_fee_minor: fee,
      });
      if (error) {
        console.error("Products and Services legacy Stripe renewal reconciliation failed", { stripeEventId: event.id, code: error.code ?? "UNKNOWN" });
        return NextResponse.json({ error: "Legacy Stripe renewal could not be reconciled" }, { status: 500 });
      }
      return new NextResponse(null, { status: 204 });
    }
    const { error } = await adminSupabase().rpc("club_record_stripe_webhook_classification", {
      p_event_id: event.id, p_merchant_entity: "madhouse_products_services", p_processing_context: "commerce",
      p_classification: "external_connect_payment", p_account_id: config.accountId, p_event_type: event.type,
      p_object_id: typeof object.id === "string" ? object.id : null,
      p_event_time: new Date(event.created * 1000).toISOString(),
      p_connect_application_id: typeof object.application === "string" ? object.application : idOf(object.application),
      p_application_fee_minor: amount(object.application_fee_amount),
    });
    if (error) {
      console.error("Products and Services Connect event classification failed", { stripeEventId: event.id, code: error.code ?? "UNKNOWN" });
      return NextResponse.json({ error: "External Stripe event could not be durably classified" }, { status: 500 });
    }
    return new NextResponse(null, { status: 204 });
  }
  let kind: string | undefined;
  const paymentAttemptReference = (object.metadata as Record<string, unknown> | undefined)?.payment_attempt_id;
  let attemptId = typeof paymentAttemptReference === "string"
    && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(paymentAttemptReference)
    ? paymentAttemptReference : null;
  let sessionId: string | null = null;
  let paymentIntentId = idOf(object.payment_intent);
  let customerId = idOf(object.customer);
  let amountMinor = amount(object.amount_total ?? object.amount);
  let refundedMinor: number | null = null;
  let currency = typeof object.currency === "string" ? object.currency.toUpperCase() : null;
  let status = typeof object.payment_status === "string" ? object.payment_status : typeof object.status === "string" ? object.status : null;

  if (event.type.startsWith("checkout.session.")) {
    sessionId = typeof object.id === "string" ? object.id : null;
    attemptId ??= typeof object.client_reference_id === "string" ? object.client_reference_id : null;
    if (event.type === "checkout.session.completed" || event.type === "checkout.session.async_payment_succeeded") kind = status === "paid" ? "checkout_paid" : "checkout_pending";
    else if (event.type === "checkout.session.async_payment_failed") kind = "checkout_failed";
    else if (event.type === "checkout.session.expired") kind = "checkout_expired";
  } else if (event.type === "payment_intent.payment_failed") {
    kind = "checkout_failed";
    amountMinor = amount(object.amount);
    paymentIntentId = typeof object.id === "string" ? object.id : null;
  } else if (["charge.refunded", "charge.dispute.created", "charge.dispute.closed"].includes(event.type)) {
    const chargeId = event.type.startsWith("charge.dispute.") ? idOf(object.charge) : typeof object.id === "string" ? object.id : null;
    if (!chargeId) return NextResponse.json({ error: "Stripe charge reference is missing" }, { status: 400 });
    try {
      const charge = await retrieveStripeCommerceCharge(chargeId);
      paymentIntentId = idOf(charge.payment_intent);
      customerId = idOf(charge.customer);
      amountMinor = amount(charge.amount);
      refundedMinor = amount(charge.amount_refunded);
      currency = typeof charge.currency === "string" ? charge.currency.toUpperCase() : currency;
      const intent = paymentIntentId ? await retrieveStripeCommercePaymentIntent(paymentIntentId) : null;
      const metadata = intent?.metadata ?? charge.metadata ?? {};
      attemptId = typeof metadata.payment_attempt_id === "string" ? metadata.payment_attempt_id : attemptId;
      if (metadata.merchant_entity !== "madhouse_products_services") return NextResponse.json({ error: "PaymentIntent belongs to a different merchant" }, { status: 400 });
      if (event.type === "charge.refunded") kind = "charge_refunded";
      else if (event.type === "charge.dispute.created") { kind = "dispute_opened"; status = "open"; }
      else { kind = "dispute_closed"; status = typeof object.status === "string" ? object.status : "lost"; }
    } catch { return NextResponse.json({ error: "Stripe payment could not be reconciled" }, { status: 500 }); }
  }
  if (!kind) return new NextResponse(null, { status: 204 });
  if (event.type.startsWith("checkout.session.") && !isStripeCheckoutSessionId(sessionId)) {
    return NextResponse.json({ error: "Stripe Checkout Session ID is invalid" }, { status: 400 });
  }
  if (!attemptId) return NextResponse.json({ error: "Stripe event is missing its payment-attempt reference" }, { status: 400 });
  const { error } = await adminSupabase().rpc("club_record_stripe_commerce_event", {
    p_event_id: event.id, p_attempt_id: attemptId, p_merchant_entity: "madhouse_products_services", p_account_id: config.accountId,
    p_event_type: kind, p_occurred_at: new Date(event.created * 1000).toISOString(), p_session_id: sessionId,
    p_payment_intent_id: paymentIntentId, p_customer_id: customerId, p_amount_minor: amountMinor,
    p_refunded_minor: refundedMinor, p_currency: currency, p_status: status,
  });
  if (error) {
    if (error.code === "42501" && kind === "checkout_expired" && sessionId) {
      const { error: classificationError } = await adminSupabase().rpc("club_record_stripe_webhook_classification", {
        p_event_id: event.id, p_merchant_entity: "madhouse_products_services", p_processing_context: "commerce", p_classification: "commerce_attempt_mismatch",
        p_account_id: config.accountId, p_event_type: event.type, p_object_id: sessionId,
        p_attempt_id: attemptId, p_event_time: new Date(event.created * 1000).toISOString(),
      });
      if (!classificationError) return new NextResponse(null, { status: 204 });
      console.error("Products and Services Stripe mismatch classification failed", {
        stripeEventId: event.id, stripeEventType: event.type, paymentAttemptId: attemptId,
        code: classificationError.code ?? "UNKNOWN",
      });
      return NextResponse.json({ error: "Stripe event mismatch could not be durably recorded" }, { status: 500 });
    }
    console.error("Products and Services Stripe event reconciliation failed", {
      stripeEventId: event.id,
      stripeEventType: event.type,
      paymentAttemptId: attemptId,
      supabaseError: {
        code: error.code,
        message: error.message,
        details: error.details,
        hint: error.hint,
      },
    });
    return NextResponse.json({ error: "Stripe event could not be reconciled" }, { status: 500 });
  }
  if (kind === "checkout_paid") {
    const admin = adminSupabase();
    const { data: paidOrder, error: apparelOrderError } = await admin.rpc("club_mark_madhouse_apparel_paid", {
      p_attempt_id: attemptId,
      p_event_id: event.id,
    });
    // Member commerce attempts do not have apparel detail rows. Ignore only
    // the expected missing-row case; paid apparel events remain retryable.
    if (apparelOrderError && !/not found|P0002/i.test(`${apparelOrderError.message} ${apparelOrderError.code ?? ""}`)) {
      return NextResponse.json({ error: "Paid apparel order could not be activated" }, { status: 500 });
    }
    if (!apparelOrderError && paidOrder && typeof paidOrder === "object" && typeof (paidOrder as Record<string, unknown>).order_id === "string") {
      const recipients = (process.env.MADHOUSE_APPAREL_ORDER_RECIPIENTS ?? "").split(",").map(value => value.trim()).filter(Boolean);
      if (recipients.length) {
        const { error: notifyError } = await admin.rpc("club_queue_madhouse_apparel_order_alert", {
          p_order_id: (paidOrder as Record<string, unknown>).order_id,
          p_recipients: recipients,
        });
        if (notifyError) {
          console.error("Paid Apparel notification enqueue failed", {
            stripeEventId: event.id,
            stripeEventType: event.type,
            paymentAttemptId: attemptId,
            orderId: (paidOrder as Record<string, unknown>).order_id,
            stage: "apparel_manager_notification_enqueue",
            errorCode: notifyError.code ?? null,
          });
          return NextResponse.json({ error: "Payment is recorded; the Apparel notification is awaiting retry." }, { status: 500 });
        }
      }
    }
  }
  if (["checkout_failed", "checkout_expired", "charge_refunded"].includes(kind)) {
    const { error: stateSyncError } = await adminSupabase().rpc("club_sync_madhouse_apparel_payment_state", {
      p_attempt_id: attemptId,
      p_event_id: event.id,
    });
    if (stateSyncError && !/not found|P0002/i.test(`${stateSyncError.message} ${stateSyncError.code ?? ""}`)) {
      return NextResponse.json({ error: "Apparel payment status could not be synchronised" }, { status: 500 });
    }
  }
  return new NextResponse(null, { status: 204 });
}
