import { NextRequest, NextResponse } from "next/server";
import { verifyStripeSignature } from "@/lib/join-provider-crypto";
import { adminSupabase } from "@/lib/supabase-admin";
import { readStripeMerchantConfig } from "@/lib/stripe-merchant";
import { isStripeCheckoutSessionId } from "@/lib/stripe-session-id";

export const runtime = "nodejs";
type StripeClassObject = {
  id: string; amount_total?: number; amount?: number; currency?: string; payment_status?: string;
  payment_intent?: string | { id: string } | null; metadata?: Record<string, string>; client_reference_id?: string;
};
type StripeEvent = { id: string; type: string; created: number; livemode?: boolean; account?: string; data: { object: StripeClassObject } };

export async function POST(request: NextRequest) {
  const body = await request.text();
  let config;
  try { config = readStripeMerchantConfig("madhouse_products_services"); }
  catch { return NextResponse.json({ error: "Products & Services class webhook is not configured" }, { status: 503 }); }
  const secret = process.env.STRIPE_PRODUCTS_SERVICES_CLASS_WEBHOOK_SECRET;
  if (!secret?.startsWith("whsec_")) return NextResponse.json({ error: "Products & Services class webhook is not configured" }, { status: 503 });
  if (!verifyStripeSignature(body, request.headers.get("stripe-signature"), secret)) return NextResponse.json({ error: "Invalid signature" }, { status: 400 });
  let event: StripeEvent;
  try { event = JSON.parse(body) as StripeEvent; } catch { return NextResponse.json({ error: "Invalid payload" }, { status: 400 }); }
  if (event.livemode !== (config.mode === "live") || (event.account && event.account !== config.accountId)) return NextResponse.json({ error: "Stripe event does not match the Products & Services account and mode" }, { status: 400 });
  // The class endpoint is separately signed and must never turn the isolated
  // owner test into a class booking. The main Products & Services endpoint
  // performs the controlled-test reconciliation instead.
  if (event.data?.object?.metadata?.r12_controlled_live_test === "1") return new NextResponse(null, { status: 204 });
  const accepted = new Set(["checkout.session.completed", "checkout.session.async_payment_succeeded", "checkout.session.async_payment_failed", "checkout.session.expired", "payment_intent.payment_failed"]);
  if (!accepted.has(event.type)) return new NextResponse(null, { status: 204 });
  const session = event.data?.object;
  const bookingId = session?.metadata?.booking_id;
  const sessionId = session?.metadata?.session_id;
  const checkoutEvent = isStripeCheckoutSessionId(session?.id);
  if (event.type.startsWith("checkout.session.") && !checkoutEvent) {
    return NextResponse.json({ error: "Stripe Checkout Session ID is invalid" }, { status: 400 });
  }
  const intentFailure = event.type === "payment_intent.payment_failed" && session?.id?.startsWith("pi_");
  if (!bookingId || !sessionId || (!checkoutEvent && !intentFailure)) {
    // Products & Services account-level event destinations also receive
    // unrelated product/order events. Persist their routing classification so
    // Stripe can stop retrying without ever attaching them to a class booking.
    const metadata = session?.metadata ?? {};
    const hasPartialClassReference = Boolean(bookingId || sessionId);
    if (hasPartialClassReference) return NextResponse.json({ error: "Class checkout metadata is incomplete" }, { status: 400 });
    const { error } = await adminSupabase().rpc("club_record_stripe_webhook_classification", {
      p_event_id: event.id, p_merchant_entity: "madhouse_products_services", p_processing_context: "classes", p_classification: "non_class_event",
      p_account_id: config.accountId, p_event_type: event.type, p_object_id: session?.id ?? null,
      p_attempt_id: typeof metadata.payment_attempt_id === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(metadata.payment_attempt_id)
        ? metadata.payment_attempt_id : null,
      p_event_time: new Date(event.created * 1000).toISOString(),
    });
    if (error) {
      console.error("Class webhook non-class event classification failed", { eventId: event.id, eventType: event.type, code: error.code ?? "UNKNOWN" });
      return NextResponse.json({ error: "Stripe event classification could not be recorded" }, { status: 500 });
    }
    return new NextResponse(null, { status: 204 });
  }
  const amount = session.amount_total ?? session.amount;
  const currency = session.currency?.toUpperCase();
  if (amount !== 1000 || currency !== "GBP") return NextResponse.json({ error: "Class checkout amount mismatch" }, { status: 400 });
  const isSuccess = event.type === "checkout.session.async_payment_succeeded" || event.type === "checkout.session.completed";
  if (isSuccess && session.payment_status !== "paid") return new NextResponse(null, { status: 204 });
  const paymentIntent = intentFailure ? session.id : typeof session.payment_intent === "string" ? session.payment_intent : session.payment_intent?.id ?? null;
  try {
    const { error } = await adminSupabase().rpc("club_record_class_stripe_event", {
      p_event_id: event.id, p_event_type: event.type, p_booking_id: bookingId, p_session_id: sessionId, p_checkout_id: checkoutEvent ? session.id : null,
      p_payment_intent_id: paymentIntent, p_amount_minor: amount, p_currency: currency, p_paid: isSuccess,
      p_event_time: new Date(event.created * 1000).toISOString(),
    });
    if (error) throw error;
    return new NextResponse(null, { status: 204 });
  } catch (error) {
    const databaseError = error as { code?: unknown };
    console.error("Class payment event could not be recorded", {
      eventId: event.id, eventType: event.type,
      code: typeof databaseError?.code === "string" ? databaseError.code : "UNKNOWN",
    });
    return NextResponse.json({ error: "Class payment event could not be recorded" }, { status: 500 });
  }
}
