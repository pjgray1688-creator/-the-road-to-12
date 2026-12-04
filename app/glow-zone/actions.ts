"use server";
import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { adminSupabase } from "@/lib/supabase-admin";
import { readStripeMerchantConfig, stripeMerchantRequest, verifyStripeMerchantAccount } from "@/lib/stripe-merchant";
import { assertStripeLiveCheckoutEnabled, stripeMerchantForCategory } from "@/lib/stripe-routing-policy";
import { retrieveStripeCommerceCheckoutSession } from "@/lib/stripe-commerce-provider";
import { siteUrl } from "@/lib/site-url";
import { resolveGlowZoneCustomerContext } from "@/lib/glow-zone-customer-context";
import { glowCustomerMissingFields, type GlowZoneCustomerDetails } from "@/lib/glow-zone-customer-details";
import { serverSupabase } from "@/lib/supabase-server";

export async function ensureGlowZoneCustomerAction() {
  const client = await serverSupabase();
  const { data: { user } } = await client.auth.getUser();
  if (!user?.email_confirmed_at) return { ok: false as const, error: "Verify your email before setting up Glow Zone." };
  const context = await resolveGlowZoneCustomerContext(client, user.id);
  if (context.state === "unavailable") return { ok: false as const, error: "Glow Zone is temporarily unavailable. Please ask reception for help." };
  if (context.state === "ready") return { ok: true as const };
  const { data, error } = await client.rpc("club_glow_ensure_customer_secure", { p_organisation_id: context.organisation.id });
  if (error || !data) {
    console.warn("glow_customer_setup_failed", { code: error?.code });
    return { ok: false as const, error: error?.code === "23505" ? "We found customer details that need a quick identity check. Please ask Glow Zone reception for help; no existing data has been changed." : "We couldn’t finish setup just now. Please try again or ask Glow Zone reception for help." };
  }
  revalidatePath("/glow-zone"); revalidatePath("/glow-zone/use"); revalidatePath("/glow-zone/buy"); revalidatePath("/account");
  return { ok: true as const };
}

export async function completeGlowZoneCustomerDetailsAction(input: Omit<GlowZoneCustomerDetails, "email">) {
  const client = await serverSupabase();
  const { data: { user } } = await client.auth.getUser();
  if (!user?.email || !user.email_confirmed_at) return { ok: false as const, error: "Verify your email before saving Glow Zone details." };
  const details: GlowZoneCustomerDetails = { ...input, email: user.email };
  if (glowCustomerMissingFields(details).length) return { ok: false as const, error: "Enter your first name, last name and mobile number." };
  const context = await resolveGlowZoneCustomerContext(client, user.id);
  if (context.state !== "ready") return { ok: false as const, error: "Your Glow Zone customer record is not ready. Please try again." };
  const { data, error } = await client.rpc("club_glow_complete_customer_details_secure", {
    p_organisation_id: context.organisation.id,
    p_first_name: details.firstName,
    p_last_name: details.lastName,
    p_phone: details.phone,
  });
  if (error || !data) return { ok: false as const, error: "We couldn’t save your Glow Zone details. No existing customer information was changed." };
  revalidatePath("/glow-zone"); revalidatePath("/glow-zone/use"); revalidatePath("/glow-zone/buy"); revalidatePath("/account");
  return { ok: true as const };
}

export async function createGlowZoneStripePurchaseAction(input: { items: Array<{ id: string; quantity: number; minutes?: number }>; idempotencyKey?: string }) {
  try {
    const client = await serverSupabase();
    const { data: { user } } = await client.auth.getUser();
    if (!user?.email || !user.email_confirmed_at) return { ok: false as const, error: "Verify your email before buying Glow Zone minutes." };
    const context = await resolveGlowZoneCustomerContext(client, user.id);
    if (context.state !== "ready" || !context.membershipPricingAvailable || context.missingDetails.length) return { ok: false as const, error: "Complete your Glow Zone customer details before checkout." };
    if (!Array.isArray(input.items) || !input.items.length || input.items.length > 12) return { ok: false as const, error: "Your Glow Zone basket could not be checked." };
    const items = input.items.map(item => ({ id: item.id, quantity: item.quantity, ...(item.id === "payg" ? { minutes: item.minutes } : {}) }));
    const idempotencyKey = input.idempotencyKey && /^[0-9a-f-]{36}$/i.test(input.idempotencyKey) ? input.idempotencyKey : randomUUID();
    const { data, error } = await client.rpc("club_glow_prepare_stripe_purchase", {
      p_organisation_id: context.organisation.id, p_items: items, p_idempotency_key: idempotencyKey,
    });
    if (error || !data || typeof data !== "object") return { ok: false as const, error: "Glow Zone checkout could not be prepared. No payment or minutes were recorded." };
    const purchase = data as Record<string, unknown>;
    const purchaseId = String(purchase.purchase_id ?? "");
    const amountMinor = Number(purchase.amount_minor);
    if (!/^[0-9a-f-]{36}$/i.test(purchaseId) || !Number.isSafeInteger(amountMinor) || amountMinor <= 0 || purchase.currency !== "GBP") return { ok: false as const, error: "Glow Zone checkout total could not be verified." };
    const entity = stripeMerchantForCategory("other_product_or_service");
    const config = readStripeMerchantConfig(entity); assertStripeLiveCheckoutEnabled(entity, config.mode);
    await verifyStripeMerchantAccount(entity);
    let session: { id: string; url: string | null; mode: string; amount_total: number | null; currency?: string | null; customer?: string | { id: string } | null; metadata?: Record<string, string> };
    const customerId = typeof purchase.customer_id === "string" ? purchase.customer_id : "";
    const stripeCustomerId = typeof purchase.stripe_customer_id === "string" ? purchase.stripe_customer_id : "";
    if (typeof purchase.checkout_session_id === "string") {
      session = await retrieveStripeCommerceCheckoutSession(purchase.checkout_session_id);
      const sessionCustomer = typeof session.customer === "string" ? session.customer : session.customer?.id;
      if (session.metadata?.glow_purchase_id !== purchaseId || session.amount_total !== amountMinor || session.currency?.toUpperCase() !== "GBP" || sessionCustomer !== stripeCustomerId) return { ok: false as const, error: "The existing Glow Zone Checkout does not match this basket." };
      if (session.mode === "payment" && session.url) return { ok: true as const, url: session.url, purchaseId };
      return { ok: false as const, error: "This Glow Zone Checkout has already completed or expired. Check your minute balance before starting another purchase." };
    }
    const stripeCustomer = stripeCustomerId
      ? { id: stripeCustomerId }
      : await stripeMerchantRequest<{ id: string }>(entity, "/customers", {
        method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", "Idempotency-Key": `r12-glow-customer-${purchaseId}` },
        body: new URLSearchParams({ email: user.email, name: `${context.details.firstName} ${context.details.lastName}`.trim(),
          "metadata[r12_customer_id]": customerId, "metadata[r12_user_id]": user.id, "metadata[glow_purchase_id]": purchaseId, "metadata[merchant_entity]": entity }),
      });
    const body = new URLSearchParams({
      mode: "payment", success_url: `${siteUrl()}/glow-zone/buy?payment=processing&purchase_id=${encodeURIComponent(purchaseId)}`,
      cancel_url: `${siteUrl()}/glow-zone/buy?payment=cancelled&purchase_id=${encodeURIComponent(purchaseId)}`,
      expires_at: String(Math.floor(Date.now() / 1000) + 60 * 60),
      customer: stripeCustomer.id, client_reference_id: purchaseId,
      "payment_method_types[0]": "card", "line_items[0][quantity]": "1", "line_items[0][price_data][currency]": "gbp",
      "line_items[0][price_data][unit_amount]": String(amountMinor),
      "line_items[0][price_data][product_data][name]": `${Number(purchase.minutes)} Glow Zone minutes`,
      "line_items[0][price_data][product_data][description]": "Glow Zone Carlton minute package",
      "metadata[glow_purchase_id]": purchaseId, "metadata[merchant_entity]": entity, "metadata[r12_user_id]": user.id, "metadata[r12_customer_id]": customerId,
      "payment_intent_data[metadata][glow_purchase_id]": purchaseId, "payment_intent_data[metadata][merchant_entity]": entity,
      "payment_intent_data[metadata][r12_user_id]": user.id, "payment_intent_data[metadata][r12_customer_id]": customerId,
    });
    session = await stripeMerchantRequest<typeof session>(entity, "/checkout/sessions", {
      method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", "Idempotency-Key": `r12-glow-zone-${purchaseId}` }, body,
    });
    if (!session.id || !session.url || session.mode !== "payment" || session.amount_total !== amountMinor || session.currency?.toUpperCase() !== "GBP") throw new Error("Stripe returned a Checkout session that does not match the prepared amount");
    const saved = await adminSupabase().rpc("club_glow_store_stripe_purchase_session", {
      p_purchase_id: purchaseId, p_account_id: config.accountId, p_session_id: session.id, p_checkout_url: session.url, p_customer_id: stripeCustomer.id,
    });
    if (saved.error || saved.data?.stored !== true) throw new Error("Checkout session could not be safely recorded");
    revalidatePath("/glow-zone/buy");
    return { ok: true as const, url: session.url, purchaseId };
  } catch {
    return { ok: false as const, error: "Glow Zone card checkout could not be started. No minutes are added until Stripe confirms payment." };
  }
}
