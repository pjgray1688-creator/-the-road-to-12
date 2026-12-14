"use server";
import { revalidatePath } from "next/cache";
import { serverSupabase } from "@/lib/supabase-server";
import { resolveClubOrganisationContext } from "@/lib/club-server-context";
import { parseMinorUnits } from "@/lib/club-money";
import { normalizeBarcode, OpenFoodFactsBarcodeProvider } from "@/lib/club-barcode";
import { searchStaffMemberRecords, type StaffMemberSearchResult } from "@/lib/club-member-search";
import { adminSupabase } from "@/lib/supabase-admin";
import { siteUrl } from "@/lib/site-url";
import { readStripeMerchantConfig } from "@/lib/stripe-merchant";
import { createStripeCommerceCheckoutSession, createStripePriceMatchCheckoutSession, expireStripeCommerceCheckoutSession, retrieveStripeCommerceCheckoutSession } from "@/lib/stripe-commerce-provider";
import { isMadhouseSystemAdministrator } from "@/lib/club-system-administration";

type Result = { ok: true; status: string; orderId: string } | { ok: false; error: string };
function paymentFailure(operation: "cash_sale" | "balance_sale", input: { organisationId: string; locationId?: string; customerId?: string }, error: unknown, message: string): Result {
  const reference = crypto.randomUUID().slice(0, 8).toUpperCase();
  const source = error as { code?: unknown; message?: unknown; details?: unknown; hint?: unknown };
  console.error("[club-shop] settlement failure", { operation, reference, organisationId: input.organisationId, locationId: input.locationId ?? null, hasCustomer: Boolean(input.customerId), code: typeof source.code === "string" ? source.code : "UNKNOWN", message: typeof source.message === "string" ? source.message.slice(0, 300) : "unknown", details: typeof source.details === "string" ? source.details.slice(0, 300) : undefined, hint: typeof source.hint === "string" ? source.hint.slice(0, 300) : undefined });
  return { ok: false, error: `${message} Ref: ${reference}` };
}
async function context(organisationId: string) { const client = await serverSupabase(); const { data: { user } } = await client.auth.getUser(); if (!user) return undefined; const resolved = await resolveClubOrganisationContext(client, user.id, organisationId); return resolved ? { ...resolved, userId: user.id } : undefined; }
type ShopContext = NonNullable<Awaited<ReturnType<typeof context>>>;
async function reserveStaffOrderStock(value: ShopContext, orderId: string) { const { error } = await (await serverSupabase()).rpc("club_reserve_order_stock", { p_order_id: orderId }); if (!error) return; try { await value.repository.cancelStaffPendingOrder(value.organisation.id, orderId); } catch {} throw new Error("stock_unavailable"); }
async function cleanupStaffSale(value: ShopContext | undefined, orderId: string | undefined) { if (!value || !orderId) return; try { await (await serverSupabase()).rpc("club_release_order_reservations", { p_order_id: orderId, p_status: "cancelled" }); } catch {} try { await value.repository.cancelStaffPendingOrder(value.organisation.id, orderId); } catch {} }
async function reserveAndSettleStaffOrder(value: ShopContext, orderId: string, settle: () => Promise<unknown>) { await reserveStaffOrderStock(value,orderId); try { await settle(); } catch (error) { await cleanupStaffSale(value,orderId); throw error; } }
async function hasUnownedPackage(value: ShopContext, items: Array<{productId:string;quantity:number}>, customerId?: string) { if (customerId) return false; const products = await value.repository.listCommerceProducts(value.organisation.id); return items.some(item => products.some(product => product.id === item.productId && Number(product.serviceCreditQuantity ?? 0)>0)); }
/** Evaluate the basket through the canonical database promotion engine. This is
 * shared by Club and Member Shop so the displayed total cannot diverge from
 * the authoritative order calculation. */
export async function evaluateCommercePromotionsAction(input: { organisationId: string; locationId?: string; userId?: string; items: Array<{ productId: string; quantity: number }>; paymentMethod?: string }): Promise<{ ok: true; pricing: { grossMinor: number; discountMinor: number; totalMinor: number; applied: unknown[] } } | { ok: false; error: string }> {
  try {
    const value = await context(input.organisationId);
    if (!value || !input.items.length || input.items.some(item => !item.productId || !Number.isInteger(item.quantity) || item.quantity < 1)) return { ok: false, error: "Price calculation unavailable — please retry." };
    const client = await serverSupabase();
    const { data, error } = await client.rpc("club_evaluate_commerce_promotions", { p_organisation_id: value.organisation.id, p_location_id: input.locationId ?? null, p_user_id: input.userId ?? value.userId, p_customer_id: null, p_items: input.items.map(item => ({ product_id: item.productId, quantity: item.quantity })), p_payment_method: input.paymentMethod ?? null });
    if (error || !data || typeof data !== "object") {
      const reference = crypto.randomUUID().slice(0, 8).toUpperCase();
      const source = error as { code?: unknown; message?: unknown; details?: unknown; hint?: unknown } | null;
      console.error("[club-shop] promotion evaluation failure", { operation: "club_evaluate_commerce_promotions", reference, organisationId: value.organisation.id, locationId: input.locationId ?? null, hasLocation: Boolean(input.locationId), callerUserId: value.userId, targetUserId: input.userId ?? value.userId, itemCount: input.items.length, code: typeof source?.code === "string" ? source.code : "UNKNOWN", message: typeof source?.message === "string" ? source.message.slice(0, 300) : "invalid response", details: typeof source?.details === "string" ? source.details.slice(0, 300) : undefined, hint: typeof source?.hint === "string" ? source.hint.slice(0, 300) : undefined });
      return { ok: false, error: `Price calculation unavailable — please retry. Ref: ${reference}` };
    }
    const result = data as Record<string, unknown>;
    return { ok: true, pricing: { grossMinor: Number(result.gross_minor ?? 0), discountMinor: Number(result.discount_minor ?? 0), totalMinor: Number(result.total_minor ?? 0), applied: Array.isArray(result.applied) ? result.applied : [] } };
  } catch (error) {
    const reference = crypto.randomUUID().slice(0, 8).toUpperCase();
    console.error("[club-shop] promotion evaluation exception", { operation: "club_evaluate_commerce_promotions", reference, organisationId: input.organisationId, locationId: input.locationId ?? null, itemCount: input.items.length, error: error instanceof Error ? error.message.slice(0, 300) : "unknown" });
    return { ok: false, error: `Price calculation unavailable — please retry. Ref: ${reference}` };
  }
}

export async function submitPriceMatchRequestAction(input: { organisationId: string; productId: string; variant?: string; retailerName: string; productUrl: string; totalPrice: string; additionalInformation?: string }): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const value = await context(input.organisationId);
    const totalMinor = parseMinorUnits(input.totalPrice);
    if (!value || !input.productId || totalMinor === undefined || totalMinor <= 0 || input.retailerName.trim().length < 2 || input.retailerName.length > 120 || input.additionalInformation && input.additionalInformation.length > 1000) return { ok: false, error: "Check the product, retailer, total price and optional information." };
    const url = new URL(input.productUrl);
    if (url.protocol !== "https:" || url.href.length > 1000) return { ok: false, error: "Enter a secure direct link to the product." };
    const { error } = await (await serverSupabase()).rpc("club_submit_price_match_request", {
      p_organisation_id: value.organisation.id, p_product_id: input.productId,
      p_variant: input.variant?.trim() ? { selected: input.variant.trim() } : {},
      p_retailer_name: input.retailerName.trim(), p_product_url: url.href,
      p_competitor_total_minor: totalMinor, p_additional_information: input.additionalInformation?.trim() || null,
    });
    if (error) return { ok: false, error: "Your request could not be submitted. Check the details and try again." };
    revalidatePath("/club"); revalidatePath("/member-hub/shop");
    return { ok: true };
  } catch { return { ok: false, error: "Your request could not be submitted. Check the secure product link and try again." }; }
}

export async function decidePriceMatchRequestAction(input: { organisationId: string; requestId: string; decision: "approve" | "counter" | "decline"; price: string; competitorAvailable: boolean; explanation: string }): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const value = await context(input.organisationId);
    if (!value || !isMadhouseSystemAdministrator(value.userId, value.organisation.id)) return { ok: false, error: "Price match management is restricted." };
    const priceMinor = input.decision === "decline" ? null : parseMinorUnits(input.price);
    if (input.decision !== "decline" && (!priceMinor || priceMinor <= 0)) return { ok: false, error: "Enter a valid offer price." };
    const { error } = await (await serverSupabase()).rpc("club_decide_price_match_request", { p_request_id: input.requestId, p_decision: input.decision, p_price_minor: priceMinor, p_competitor_available: input.competitorAvailable, p_explanation: input.explanation.trim() });
    if (error) return { ok: false, error: "The request could not be updated. Refresh the page and try again." };
    revalidatePath("/club"); revalidatePath("/club/price-matches"); revalidatePath("/member-hub/shop");
    return { ok: true };
  } catch { return { ok: false, error: "The request could not be updated." }; }
}

export async function decidePriceMatchRequestFormAction(formData: FormData) {
  const result = await decidePriceMatchRequestAction({ organisationId: String(formData.get("organisationId") ?? ""), requestId: String(formData.get("requestId") ?? ""), decision: String(formData.get("decision") ?? "decline") as "approve" | "counter" | "decline", price: String(formData.get("price") ?? ""), competitorAvailable: formData.get("competitorAvailable") === "on", explanation: String(formData.get("explanation") ?? "") });
  if (!result.ok) throw new Error(result.error);
  revalidatePath("/club");
}

export async function beginApprovedPriceMatchCheckoutAction(input: { organisationId: string; requestId: string; locationId: string; idempotencyKey: string }): Promise<{ ok: true; url: string } | { ok: false; error: string }> {
  let attemptId = ""; let sessionId = "";
  try {
    const value = await context(input.organisationId);
    if (!value || !input.requestId || !input.locationId || !input.idempotencyKey || input.idempotencyKey.length > 160) return { ok: false, error: "This approved offer is unavailable." };
    const client = await serverSupabase(); const { data: { user } } = await client.auth.getUser();
    if (!user?.email || !user.email_confirmed_at) return { ok: false, error: "Sign in with a verified email to continue." };
    const { data, error } = await client.rpc("club_begin_price_match_checkout", { p_request_id: input.requestId, p_location_id: input.locationId, p_idempotency_key: input.idempotencyKey });
    if (error || !data || typeof data !== "object") return { ok: false, error: "This approved offer could not be used. It may have expired or already been redeemed." };
    const payload = data as Record<string, unknown>; const order = payload.order as Record<string, unknown>; const attempt = payload.attempt as Record<string, unknown>;
    attemptId = String(attempt.id ?? ""); const orderId = String(order.id ?? ""); const amountMinor = Number(payload.price_minor); const productName = String(payload.product_name ?? "");
    if (!attemptId || !orderId || !Number.isSafeInteger(amountMinor) || amountMinor <= 0 || !productName) throw new Error("Invalid server checkout records");
    const config = readStripeMerchantConfig("madhouse_products_services");
    const checkout = await createStripePriceMatchCheckoutSession({ attemptId, orderId, requestId: input.requestId, userId: user.id, customerEmail: user.email, productName, amountMinor, currency: "GBP",
      successUrl: `${siteUrl()}/member-hub/shop?org=${encodeURIComponent(value.organisation.id)}&payment=processing&attempt_id=${encodeURIComponent(attemptId)}`,
      cancelUrl: `${siteUrl()}/member-hub/shop?org=${encodeURIComponent(value.organisation.id)}&payment=cancelled&attempt_id=${encodeURIComponent(attemptId)}` });
    sessionId = checkout.id;
    const admin = adminSupabase();
    const bound = await admin.rpc("club_bind_stripe_commerce_account", { p_attempt_id: attemptId, p_account_id: config.accountId });
    if (bound.error) throw new Error("Stripe account binding failed");
    const stored = await admin.rpc("club_store_stripe_commerce_session", { p_attempt_id: attemptId, p_account_id: config.accountId, p_session_id: checkout.id, p_customer_id: typeof checkout.customer === "string" ? checkout.customer : checkout.customer?.id ?? null });
    if (stored.error || !checkout.url) throw new Error("Stripe session linking failed");
    return { ok: true, url: checkout.url };
  } catch {
    if (sessionId) { try { await expireStripeCommerceCheckoutSession(sessionId); } catch {} }
    if (attemptId) { try { await adminSupabase().rpc("club_abort_stripe_commerce_attempt", { p_attempt_id: attemptId, p_reason: "Price-match checkout could not be linked" }); } catch {} }
    return { ok: false, error: "Secure checkout could not be started. No payment was confirmed." };
  }
}

export async function listMemberPriceMatchOffersAction(organisationId: string): Promise<Array<{ id: string; productName: string; variant: string; priceMinor: number; status: string }>> {
  try {
    const value = await context(organisationId); if (!value) return [];
    const { data, error } = await (await serverSupabase()).rpc("club_list_member_price_match_offers", { p_organisation_id: value.organisation.id });
    if (error || !Array.isArray(data)) return [];
    return data.map((row: Record<string, unknown>) => ({ id: String(row.id), productName: String(row.product_name ?? "Product"), variant: typeof row.variant === "object" && row.variant ? String((row.variant as Record<string, unknown>).selected ?? "") : "", priceMinor: Number(row.price_minor), status: String(row.status) })).filter(row => Number.isSafeInteger(row.priceMinor) && row.priceMinor > 0);
  } catch { return []; }
}
async function locationAuthorized(organisationId: string, locationId: string) { const client = await serverSupabase(); const { data, error } = await client.rpc("club_location_authorized", { p_organisation_id: organisationId, p_location_id: locationId }); return !error && data === true; }
export async function purchaseAction(input: { organisationId: string; productId?: string; items?: Array<{ productId: string; quantity: number }>; locationId?: string; quantity?: number; payment: "balance" | "cash_box"; idempotencyKey?: string }): Promise<Result> {
  let createdOrderId: string | undefined;
  try { const value = await context(input.organisationId); const items = input.items ?? (input.productId && input.quantity ? [{ productId: input.productId, quantity: input.quantity }] : []); const key = input.idempotencyKey?.trim() || crypto.randomUUID(); if (!value || !items.length || input.quantity !== undefined && (!Number.isInteger(input.quantity) || input.quantity < 1) || items.some(item => !Number.isInteger(item.quantity) || item.quantity < 1) || input.payment === "cash_box" && !input.locationId) return { ok: false, error: input.payment === "cash_box" ? "Choose a location for cash-box payment." : "This purchase isn’t available." }; const order = await value.repository.createCommerceOrder({ organisationId: value.organisation.id, locationId: input.locationId, userId: value.userId, channel: "member_app", currency: "GBP", items, idempotencyKey: key }); createdOrderId = order.id; const reservationClient = await serverSupabase(); const { error: reservationError } = await reservationClient.rpc("club_reserve_order_stock", { p_order_id: order.id }); if (reservationError) return { ok: false, error: "That item is no longer available at the selected gym." }; if (input.payment === "balance") await value.repository.spendBalance(order.id, order.totalMinor, `${key}:balance`); else await value.repository.declareCash({ organisationId: value.organisation.id, locationId: input.locationId, purpose: "commerce_order", userId: value.userId, orderId: order.id, amountMinor: order.totalMinor, currency: order.currency, idempotencyKey: `${key}:cash` }); revalidatePath("/club/shop"); return { ok: true, status: input.payment === "balance" ? "paid" : "awaiting_cash_verification", orderId: order.id }; } catch (error) { if (createdOrderId) { try { const cleanup = await serverSupabase(); await cleanup.rpc("club_release_order_reservations", { p_order_id: createdOrderId, p_status: "cancelled" }); } catch {} } console.error("[club-shop] purchase failed", { operation: error instanceof Error && "operation" in error ? error.operation : "purchase" }); return { ok: false, error: "Purchase couldn’t be completed." }; }
}

export async function beginExternalPaymentAttemptAction(input: { organisationId: string; items: Array<{ productId: string; quantity: number }>; locationId?: string; balanceAmountMinor: number; externalMethod: "card" | "klarna" | "clearpay" | "paypal"; idempotencyKey: string }) : Promise<{ ok: true; orderId: string; url: string } | { ok: false; error: string }> {
  let attemptId: string | undefined; let sessionId: string | undefined;
  try {
    const value = await context(input.organisationId);
    if (!value || !input.items.length || input.items.some(line => !line.productId || !Number.isSafeInteger(line.quantity) || line.quantity < 1 || line.quantity > 50) || !input.idempotencyKey.trim() || input.idempotencyKey.length > 160 || input.externalMethod !== "card" || input.balanceAmountMinor !== 0) return { ok: false, error: "This payment method or Balance split is not available for this basket." };
    const config = readStripeMerchantConfig("madhouse_products_services");
    const client = await serverSupabase(); const { data: { user } } = await client.auth.getUser();
    if (!user?.email || !user.email_confirmed_at) return { ok: false, error: "Sign in with a confirmed email to pay by card." };
    const { data, error } = await client.rpc("club_begin_stripe_commerce_attempt", {
      p_organisation_id: value.organisation.id, p_location_id: input.locationId ?? null,
      p_items: input.items.map(line => ({ product_id: line.productId, quantity: line.quantity })), p_idempotency_key: input.idempotencyKey.trim(),
    });
    if (error || !data || typeof data !== "object") return { ok: false, error: "This basket is not configured for Products and Services card checkout." };
    const payload = data as Record<string, unknown>; const order = payload.order as Record<string, unknown> | undefined; const attempt = payload.attempt as Record<string, unknown> | undefined;
    attemptId = String(attempt?.id ?? ""); const orderId = String(order?.id ?? "");
    const linesRaw = Array.isArray(payload.lines) ? payload.lines as Array<Record<string, unknown>> : [];
    const totalMinor = Number(order?.total_minor); const currency = String(order?.currency ?? "").toUpperCase();
    if (!attemptId || !orderId || !Number.isSafeInteger(totalMinor) || totalMinor <= 0 || !linesRaw.length) throw new Error("Stripe order details are incomplete");
    const lines = linesRaw.map(line => ({ productId: String(line.product_id), stripeProductId: String(line.stripe_product_id), stripePriceId: String(line.stripe_price_id), quantity: Number(line.quantity), unitPriceMinor: Number(line.unit_price_minor), currency: String(line.currency).toUpperCase() }));
    const session = await createStripeCommerceCheckoutSession({ attemptId, orderId, userId: user.id, customerEmail: user.email, totalMinor, currency,
      successUrl: `${siteUrl()}/member-hub/shop?org=${encodeURIComponent(value.organisation.id)}&payment=processing&attempt_id=${encodeURIComponent(attemptId)}`,
      cancelUrl: `${siteUrl()}/member-hub/shop?org=${encodeURIComponent(value.organisation.id)}&payment=cancelled&attempt_id=${encodeURIComponent(attemptId)}`, lines });
    sessionId = session.id;
    const admin = adminSupabase();
    const bound = await admin.rpc("club_bind_stripe_commerce_account", { p_attempt_id: attemptId, p_account_id: config.accountId });
    if (bound.error) throw new Error("Stripe merchant account could not be bound to the payment attempt");
    const stored = await admin.rpc("club_store_stripe_commerce_session", { p_attempt_id: attemptId, p_account_id: config.accountId, p_session_id: session.id, p_customer_id: typeof session.customer === "string" ? session.customer : session.customer?.id ?? null });
    if (stored.error || !session.url) throw new Error("Stripe Checkout session could not be linked to the order");
    return { ok: true, orderId, url: session.url };
  } catch {
    if (sessionId) { try { await expireStripeCommerceCheckoutSession(sessionId); } catch {} }
    if (attemptId) { try { await adminSupabase().rpc("club_abort_stripe_commerce_attempt", { p_attempt_id: attemptId, p_reason: "Checkout could not be linked" }); } catch {} }
    return { ok: false, error: "Payment couldn’t be started. Your order was not marked paid." };
  }
}

export async function resumeStripeCommerceCheckoutAction(attemptId: string): Promise<{ ok: true; state: "open" | "pending" | "expired"; url?: string } | { ok: false; error: string }> {
  try {
    const client = await serverSupabase(); const { data: { user } } = await client.auth.getUser();
    if (!user || !/^[0-9a-f-]{36}$/i.test(attemptId)) return { ok: false, error: "This checkout cannot be resumed." };
    const config = readStripeMerchantConfig("madhouse_products_services");
    const { data, error } = await adminSupabase().rpc("club_get_stripe_commerce_checkout_resume", { p_attempt_id: attemptId, p_user_id: user.id });
    if (error || !data || typeof data !== "object") return { ok: false, error: "This checkout is no longer available." };
    const payload = data as Record<string, unknown>; const attempt = payload.attempt as Record<string, unknown>;
    if (attempt.stripe_merchant_entity !== "madhouse_products_services" || attempt.stripe_account_id !== config.accountId || !attempt.stripe_checkout_session_id) return { ok: false, error: "This checkout is not linked to the Products and Services account." };
    if (attempt.status !== "pending") return { ok: true, state: "pending" };
    const session = await retrieveStripeCommerceCheckoutSession(String(attempt.stripe_checkout_session_id));
    const customerId = typeof session.customer === "string" ? session.customer : session.customer?.id;
    if (session.id !== attempt.stripe_checkout_session_id || session.amount_total !== Number(attempt.external_amount_minor)
      || (attempt.stripe_customer_id && customerId !== attempt.stripe_customer_id)
      || session.metadata?.merchant_entity !== "madhouse_products_services" || session.metadata?.payment_attempt_id !== attemptId) {
      return { ok: false, error: "Stripe Checkout does not match this order." };
    }
    if (session.status === "open" && session.url) return { ok: true, state: "open", url: session.url };
    if (session.status === "expired") {
      await adminSupabase().rpc("club_abort_stripe_commerce_attempt", { p_attempt_id: attemptId, p_reason: "Stripe Checkout expired" });
      return { ok: true, state: "expired" };
    }
    return { ok: true, state: "pending" };
  } catch { return { ok: false, error: "Checkout status could not be verified." }; }
}

export async function cancelPaymentAttemptAction(attemptId: string, reason = "Customer cancelled") {
  try { const client = await serverSupabase(); const { data, error } = await client.rpc("club_release_payment_attempt", { p_attempt_id: attemptId, p_reason: reason }); if (error) return { ok: false, error: "Payment attempt could not be cancelled." }; return { ok: true, result: data }; } catch { return { ok: false, error: "Payment attempt could not be cancelled." }; }
}

export async function staffCashSaleAction(input: { organisationId: string; productId?: string; items?: Array<{ productId: string; quantity: number }>; locationId: string; customerId?: string; amountTenderedMinor?: number; idempotencyKey?: string }): Promise<Result> {
  let value: ShopContext | undefined; let createdOrderId: string | undefined;
  try {
    value = await context(input.organisationId);
    const items = input.items ?? (input.productId ? [{ productId: input.productId, quantity: 1 }] : []);
    const key = input.idempotencyKey?.trim() || crypto.randomUUID();
    const client = await serverSupabase();
    const { data: locationAllowed } = await client.rpc("club_location_authorized", { p_organisation_id: input.organisationId, p_location_id: input.locationId });
    if (!value || !locationAllowed || !(await value.repository.hasCapability(value.organisation.id, value.userId, "payments.record_cash")) || !input.locationId || !items.length || items.some(item => !item.productId || !Number.isInteger(item.quantity) || item.quantity < 1) || input.amountTenderedMinor !== undefined && (!Number.isInteger(input.amountTenderedMinor) || input.amountTenderedMinor < 0)) return { ok: false, error: "Check the basket and your cash permissions." };
    if (input.customerId && !(await value.repository.listCustomers(input.organisationId)).some(customer => customer.id === input.customerId)) return { ok: false, error: "That customer is not available." };
    if (await hasUnownedPackage(value, items, input.customerId)) return { ok: false, error: "Select the Member/customer who will own this PT package." };
    const order = await value.repository.createCommerceOrder({ organisationId: value.organisation.id, locationId: input.locationId, customerId: input.customerId, channel: "staff_checkout", currency: "GBP", items, idempotencyKey: key }); createdOrderId=order.id;
    if (input.amountTenderedMinor !== undefined && input.amountTenderedMinor < order.totalMinor) { await cleanupStaffSale(value,createdOrderId); return { ok: false, error: "Amount tendered is less than the sale total." }; }
    await reserveAndSettleStaffOrder(value, order.id, () => value!.repository.recordCashPayment(order.id, order.totalMinor, `${key}:cash`));
    await value.repository.appendAuditEvent({ organisationId: value.organisation.id, action: "payment.cash_recorded", targetType: "order", targetId: order.id });
    revalidatePath("/club/shop");
    return { ok: true, status: "paid", orderId: order.id };
  } catch (error) {
    await cleanupStaffSale(value,createdOrderId);
    return paymentFailure("cash_sale", input, error, "Cash sale couldn’t be completed.");
  }
}

export async function cancelStaffPendingOrderAction(input: { organisationId: string; orderId: string }): Promise<{ ok: true } | { ok: false; error: string }> {
  try { const value = await context(input.organisationId); if (!value || !(await value.repository.hasCapability(value.organisation.id, value.userId, "payments.record_cash"))) return { ok: false, error: "You don’t have permission to void orders." }; await value.repository.cancelStaffPendingOrder(value.organisation.id, input.orderId); await value.repository.appendAuditEvent({ organisationId: value.organisation.id, action: "order.staff_pending_voided", targetType: "order", targetId: input.orderId }); revalidatePath("/club/payments"); revalidatePath("/club/shop"); return { ok: true }; } catch { return { ok: false, error: "This order could not be voided." }; }
}

export async function staffIssueRefundAction(input: { organisationId: string; paymentId: string; allocations: Array<{ orderItemId: string; quantity: number }>; reason: string; externalReference?: string; idempotencyKey: string }): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const value = await context(input.organisationId);
    const reason = input.reason.trim();
    if (!value || !(await value.repository.hasCapability(value.organisation.id, value.userId, "refunds.issue")) || !input.paymentId || !input.allocations.length || input.allocations.length > 30 || input.allocations.some(line => !line.orderItemId || !Number.isSafeInteger(line.quantity) || line.quantity < 1) || reason.length < 3 || reason.length > 240 || !input.idempotencyKey.trim()) {
      return { ok: false, error: "Check your refund permission, selected items and reason." };
    }
    const { error } = await (await serverSupabase()).rpc("club_issue_staff_line_refund", {
      p_payment_id: input.paymentId,
      p_allocations: input.allocations.map(line => ({ order_item_id: line.orderItemId, quantity: line.quantity })),
      p_reason: reason,
      p_external_reference: input.externalReference?.trim() || null,
      p_idempotency_key: input.idempotencyKey.trim(),
    });
    if (error) return { ok: false, error: error.code === "22023" ? "The selected quantities are no longer refundable, or the tender cannot cover this refund." : "Refund could not be recorded." };
    revalidatePath("/club/shop");
    revalidatePath("/club/payments");
    return { ok: true };
  } catch {
    return { ok: false, error: "Refund could not be recorded." };
  }
}

export async function previewTillCloseAction(input: { organisationId: string; locationId: string; businessDate: string; registerName?: string }) {
  try {
    const value = await context(input.organisationId);
    if (!value || !(await value.repository.hasCapability(value.organisation.id, value.userId, "cash.reconcile"))) return { ok: false as const, error: "Till reconciliation access is required." };
    const { data, error } = await (await serverSupabase()).rpc("club_preview_till_close", { p_organisation_id: value.organisation.id, p_location_id: input.locationId, p_business_date: input.businessDate, p_register_name: input.registerName?.trim() || "Main till" });
    if (error || !data || typeof data !== "object") return { ok: false as const, error: "Expected cash could not be calculated for this period." };
    const result = data as Record<string, unknown>;
    const close = result.close && typeof result.close === "object" ? result.close as Record<string, unknown> : undefined;
    return { ok: true as const, expectedMinor: Number(result.expected_cash_minor ?? 0), alreadyClosed: result.already_closed === true, closedAt: close?.closed_at ? String(close.closed_at) : undefined };
  } catch { return { ok: false as const, error: "Expected cash could not be calculated." }; }
}

export async function completeTillCloseAction(input: { organisationId: string; locationId: string; businessDate: string; registerName?: string; countedAmount: string; notes?: string; idempotencyKey: string }) {
  try {
    const value = await context(input.organisationId);
    const countedMinor = parseMinorUnits(input.countedAmount);
    const notes = input.notes?.trim() ?? "";
    if (!value || !(await value.repository.hasCapability(value.organisation.id, value.userId, "cash.reconcile")) || !input.locationId || !/^\d{4}-\d{2}-\d{2}$/.test(input.businessDate) || countedMinor === undefined || countedMinor < 0 || notes.length > 500 || !input.idempotencyKey.trim()) return { ok: false as const, error: "Check the location, counted cash and close details." };
    const { data, error } = await (await serverSupabase()).rpc("club_complete_till_close", { p_organisation_id: value.organisation.id, p_location_id: input.locationId, p_business_date: input.businessDate, p_register_name: input.registerName?.trim() || "Main till", p_counted_cash_minor: countedMinor, p_notes: notes || null, p_idempotency_key: input.idempotencyKey.trim() });
    if (error) return { ok: false as const, error: error.code === "23505" ? "This till and date already have a completed close." : "Till close could not be completed. Refresh and check the period." };
    const result = data && typeof data === "object" ? data as Record<string, unknown> : {};
    revalidatePath("/club/shop");
    revalidatePath("/club");
    return { ok: true as const, varianceMinor: Number(result.variance_minor ?? 0) };
  } catch { return { ok: false as const, error: "Till close could not be completed." }; }
}

export async function topUpBalanceAction(input: { organisationId: string; locationId: string; customerId: string; amount: string; notes?: string }): Promise<{ ok: true; balanceMinor: number } | { ok: false; error: string }> {
  try { const value = await context(input.organisationId); const amountMinor = parseMinorUnits(input.amount); if (!value || !(await locationAuthorized(input.organisationId, input.locationId)) || !(await value.repository.hasCapability(value.organisation.id, value.userId, "payments.record_cash")) || !input.customerId || !input.locationId || amountMinor === undefined || amountMinor <= 0) return { ok: false, error: "Choose a member, location and valid amount." }; const entry = await value.repository.recordBalanceCashTopUp({ organisationId: value.organisation.id, locationId: input.locationId, customerId: input.customerId, amountMinor, currency: "GBP", idempotencyKey: crypto.randomUUID(), notes: input.notes }); const account = await value.repository.getBalanceAccountForCustomer(value.organisation.id, input.customerId); revalidatePath("/club/shop"); return { ok: true, balanceMinor: account?.balanceMinor ?? entry.balanceAfterMinor }; } catch { return { ok: false, error: "Balance top-up couldn’t be completed." }; }
}

export async function staffBalanceSaleAction(input: { organisationId: string; locationId: string; customerId: string; items: Array<{ productId: string; quantity: number }>; idempotencyKey?: string }): Promise<Result> {
  try { const value = await context(input.organisationId); const key = input.idempotencyKey?.trim() || crypto.randomUUID(); if (!value || !(await locationAuthorized(value.organisation.id, input.locationId)) || !(await value.repository.hasCapability(value.organisation.id, value.userId, "payments.record_cash")) || !input.customerId || !input.locationId || !input.items.length) return { ok: false, error: "Select a member and add products." }; const customer = (await value.repository.listCustomers(value.organisation.id)).find(item => item.id === input.customerId); if (!customer) return { ok: false, error: "That member is not available." }; const order = await value.repository.createCommerceOrder({ organisationId: value.organisation.id, locationId: input.locationId, customerId: customer.id, userId: customer.userId, channel: "staff_checkout", currency: "GBP", items: input.items, idempotencyKey: key }); await reserveAndSettleStaffOrder(value,order.id,()=>value.repository.staffSpendBalance(order.id,order.totalMinor,`${key}:balance`)); revalidatePath("/club/shop"); return { ok: true, status: "paid", orderId: order.id }; } catch (error) { return paymentFailure("balance_sale", input, error, "Balance payment couldn’t be completed."); }
}
export async function staffSplitSaleAction(input: { organisationId: string; locationId: string; customerId: string; items: Array<{ productId: string; quantity: number }>; balanceMinor: number; cashMinor: number; amountTenderedMinor?: number; idempotencyKey?: string }): Promise<Result> {
  try { const value = await context(input.organisationId); const key=input.idempotencyKey?.trim()||crypto.randomUUID(); if(!value||!(await locationAuthorized(input.organisationId,input.locationId))||!(await value.repository.hasCapability(value.organisation.id,value.userId,"payments.record_cash"))||!input.customerId||input.balanceMinor<0||input.cashMinor<0||input.amountTenderedMinor!==undefined&&input.amountTenderedMinor<input.cashMinor) return {ok:false,error:"Check payment amounts and permissions."}; const customer=(await value.repository.listCustomers(value.organisation.id)).find(item=>item.id===input.customerId); if(!customer)return{ok:false,error:"That member is not available."}; if(await hasUnownedPackage(value,input.items,customer.id))return{ok:false,error:"Select the Member/customer who will own this PT package."}; const order=await value.repository.createCommerceOrder({organisationId:value.organisation.id,locationId:input.locationId,customerId:customer.id,userId:customer.userId,channel:"staff_checkout",currency:"GBP",items:input.items,idempotencyKey:key}); await reserveAndSettleStaffOrder(value,order.id,()=>value.repository.staffSettleSplitPayment(order.id,input.balanceMinor,input.cashMinor,key)); revalidatePath("/club/shop"); return {ok:true,status:"paid",orderId:order.id}; } catch(error) { return paymentFailure("balance_sale",input,error,"Balance payment couldn’t be completed."); }
}

export async function searchStaffCustomersAction(input: { organisationId: string; query: string }): Promise<{ ok: true; customers: StaffMemberSearchResult[] } | { ok: false; error: string }> {
  try {
    const value = await context(input.organisationId);
    const query = input.query.trim().toLocaleLowerCase();
    if (!value || !(await value.repository.hasCapability(value.organisation.id, value.userId, "members.view"))) return { ok: false, error: "Customer search is not available." };
    if (query.length < 2) return { ok: true, customers: [] };
    // Member summaries are the authoritative directory source. Customer rows are
    // only an optional commerce link and must never make a valid member vanish.
    const members = await value.repository.listMemberSummaries(value.organisation.id);
    let customers = [] as Awaited<ReturnType<typeof value.repository.listCustomers>>;
    try { customers = await value.repository.listCustomers(value.organisation.id); } catch { customers = []; }
    const results = searchStaffMemberRecords(value.organisation.id, query, customers, members);
    console.info("[club-shop] member search", { organisationContext: Boolean(value.organisation.id), customerCount: customers.length, memberSummaryCount: members.length, resultCount: results.length });
    return { ok: true, customers: results };
  } catch { return { ok: false, error: "Customer search could not be completed." }; }
}

/** Ensure a real member has the commerce identity required by order APIs. */
export async function ensureStaffMemberCustomerAction(input: { organisationId: string; memberId: string }): Promise<{ ok: true; customerId: string } | { ok: false; error: string }> {
  try {
    const value = await context(input.organisationId);
    if (!value || !(await value.repository.hasCapability(value.organisation.id, value.userId, "payments.take"))) return { ok: false, error: "You don’t have permission to take payment." };
    const [members, customers] = await Promise.all([value.repository.listMemberSummaries(value.organisation.id), value.repository.listCustomers(value.organisation.id)]);
    const member = members.find(item => item.id === input.memberId && item.active);
    if (!member) return { ok: false, error: "That member is not available in this organisation." };
    const existing = customers.find(item => item.userId === member.userId);
    const ensureBalance = async (customerId: string) => { await value.repository.ensureBalanceAccountForCustomer(value.organisation.id, customerId, "GBP"); return { ok: true as const, customerId }; };
    if (existing) return ensureBalance(existing.id);
    try {
      const created = await value.repository.createCustomer({ organisationId: value.organisation.id, userId: member.userId, displayName: member.displayName, ...(member.email ? { email: member.email } : {}), status: "member" });
      return ensureBalance(created.id);
    } catch {
      // A concurrent checkout may have won the unique organisation/user race.
      const retry = (await value.repository.listCustomers(value.organisation.id)).find(item => item.userId === member.userId);
      return retry ? ensureBalance(retry.id) : { ok: false, error: "This member could not be prepared for checkout." };
    }
  } catch { return { ok: false, error: "This member could not be prepared for checkout." }; }
}

/** Resolve the member's stored-value account before payment is chosen. */
export async function getStaffCustomerBalanceAction(input: { organisationId: string; customerId: string }): Promise<{ ok: true; balanceMinor?: number; currency?: string; status?: string } | { ok: false; error: string }> {
  try {
    const value = await context(input.organisationId);
    if (!value || !(await value.repository.hasCapability(value.organisation.id, value.userId, "payments.take"))) return { ok: false, error: "Balance details are not available." };
    const customer = (await value.repository.listCustomers(value.organisation.id)).find(item => item.id === input.customerId && item.organisationId === value.organisation.id);
    if (!customer) return { ok: false, error: "That member is not available." };
    const ensured = await value.repository.ensureBalanceAccountForCustomer(value.organisation.id, customer.id, "GBP");
    if (!ensured || ensured.status !== "active") return { ok: true, status: ensured?.status };
    const account = await value.repository.getBalanceAccountForCustomer(value.organisation.id, customer.id);
    return { ok: true, balanceMinor: account?.balanceMinor ?? 0, currency: ensured.currency, status: ensured.status };
  } catch { return { ok: false, error: "Balance details could not be loaded." }; }
}

/** Prepare an already-linked commerce customer for stored-value display. This
 * creates only the zero-balance account shell; it never credits value. */
export async function ensureStaffCustomerBalanceAction(input: { organisationId: string; customerId: string }): Promise<{ ok: true; balanceMinor: number; currency: string; status: string } | { ok: false; error: string }> {
  try {
    const value = await context(input.organisationId);
    if (!value || !(await value.repository.hasCapability(value.organisation.id, value.userId, "payments.take"))) return { ok: false, error: "Balance details are not available." };
    const customer = (await value.repository.listCustomers(value.organisation.id)).find(item => item.id === input.customerId && item.organisationId === value.organisation.id);
    if (!customer) return { ok: false, error: "That member is not available." };
    const account = await value.repository.ensureBalanceAccountForCustomer(value.organisation.id, customer.id, "GBP");
    return { ok: true, balanceMinor: account.balanceMinor, currency: account.currency, status: account.status };
  } catch { return { ok: false, error: "Balance details could not be loaded." }; }
}

export async function recordMembershipCashPaymentAction(input: { organisationId: string; obligationId: string; locationId: string; amountMinor: number; currency?: string; idempotencyKey?: string; receiptDate: string; billingPeriodStart: string; billingPeriodEnd: string; paidThroughDate: string; verificationNote: string }): Promise<{ ok: true; coverageNeedsReview: boolean } | { ok: false; error: string }> {
  try {
    const value = await context(input.organisationId);
    if (!value || !input.obligationId || !input.locationId || !Number.isInteger(input.amountMinor) || input.amountMinor <= 0 || !(await value.repository.hasCapability(value.organisation.id, value.userId, "payments.record_cash"))) return { ok: false, error: "You don’t have permission to record membership cash." };
    if (!input.receiptDate || !input.billingPeriodStart || !input.billingPeriodEnd || !input.paidThroughDate || input.verificationNote.trim().length < 3) return { ok: false, error: "Record the received date, billing period, paid-through date and verification note." };
    const { data, error } = await (await serverSupabase()).rpc("club_record_verified_membership_cash_payment", { p_organisation_id: value.organisation.id, p_obligation_id: input.obligationId, p_location_id: input.locationId, p_amount_minor: input.amountMinor, p_currency: input.currency ?? "GBP", p_idempotency_key: input.idempotencyKey?.trim() || crypto.randomUUID(), p_receipt_date: input.receiptDate, p_billing_period_start: input.billingPeriodStart, p_billing_period_end: input.billingPeriodEnd, p_paid_through_date: input.paidThroughDate, p_verification_note: input.verificationNote.trim() });
    if (error) return { ok: false, error: "Membership cash payment could not be recorded." };
    revalidatePath("/club/members"); revalidatePath("/club/membership-billing"); revalidatePath("/club/payments"); revalidatePath("/club");
    const result = data && typeof data === "object" ? data as { coverageNeedsReview?: unknown } : {};
    return { ok: true, coverageNeedsReview: result.coverageNeedsReview === true };
  } catch { return { ok: false, error: "Membership cash payment could not be recorded." }; }
}

export async function reconcileCashAction(input: { organisationId: string; declarationId: string; status: "confirmed" | "rejected" | "discrepancy"; notes?: string; discrepancyMinor?: number }): Promise<{ ok: true } | { ok: false; error: string }> {
  try { const value = await context(input.organisationId); if (!value || !["gym_staff", "gym_admin", "owner"].includes(value.member.role) || !(await value.repository.hasCapability(value.organisation.id, value.userId, "cash.reconcile"))) return { ok: false, error: "You don’t have permission to reconcile cash." }; const declaration = await value.repository.reconcileCash(input.declarationId, input.status, input.notes, input.discrepancyMinor); await value.repository.appendAuditEvent({ organisationId: value.organisation.id, action: input.status === "confirmed" ? "cash.declaration_confirmed" : input.status === "discrepancy" ? "cash.discrepancy_recorded" : "cash.declaration_rejected", targetType: "cash_declaration", targetId: declaration.id, reason: input.notes }); revalidatePath("/club/shop"); revalidatePath("/club/reception"); return { ok: true }; } catch (error) { console.error("[club-shop] cash reconciliation failed", { operation: "reconcile_cash" }); return { ok: false, error: "Cash declaration couldn’t be updated." }; }
}

export async function linkProductBarcodeAction(input: { organisationId: string; productId: string; barcode: string }): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const value = await context(input.organisationId); const barcode = normalizeBarcode(input.barcode);
    if (!value || !barcode || !(await value.repository.hasCapability(value.organisation.id, value.userId, "inventory.adjust"))) return { ok: false, error: "You don’t have permission to link barcodes." };
    const product = (await value.repository.listCommerceProducts(value.organisation.id)).find(item => item.id === input.productId && item.active);
    if (!product) return { ok: false, error: "Product not found." };
    const existing = (await value.repository.listCommerceProducts(value.organisation.id)).find(item => item.id !== product.id && item.barcode === barcode);
    if (existing) return { ok: false, error: `Barcode is already linked to ${existing.name}.` };
    await value.repository.saveCommerceProduct({ ...product, barcode });
    revalidatePath("/club/shop"); revalidatePath("/club/products");
    return { ok: true };
  } catch { return { ok: false, error: "Barcode could not be linked." }; }
}

export async function adjustStockAction(input: { organisationId: string; locationId: string; productId: string; quantityDelta?: number; countedQuantity?: number; reason: string }): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const value = await context(input.organisationId);
    if (!value || !(await value.repository.hasCapability(value.organisation.id, value.userId, "inventory.adjust"))) return { ok: false, error: "You don’t have permission to adjust stock." };
    const counted = input.countedQuantity !== undefined;
    const countedQuantity = input.countedQuantity;
    if ((!counted && (!Number.isInteger(input.quantityDelta) || input.quantityDelta === 0)) || (counted && (countedQuantity === undefined || !Number.isInteger(countedQuantity) || countedQuantity < 0)) || !input.locationId || !input.productId || !input.reason.trim()) return { ok: false, error: "Enter a valid stock quantity and reason." };
    let quantityDelta = input.quantityDelta ?? 0;
    if (counted) { const current = (await value.repository.listStockBalances(value.organisation.id, input.locationId)).find(item => item.productId === input.productId)?.onHand; quantityDelta = input.countedQuantity! - (current ?? 0); if (quantityDelta === 0) return { ok: true }; }
    await value.repository.adjustInventory({ organisationId: value.organisation.id, locationId: input.locationId, productId: input.productId, movementType: counted ? "stocktake_adjustment" : "manual_adjustment", quantityDelta, reason: input.reason.trim(), idempotencyKey: crypto.randomUUID() });
    await value.repository.appendAuditEvent({ organisationId: value.organisation.id, action: "inventory.adjusted", targetType: "commerce_product", targetId: input.productId, reason: input.reason.trim() });
    revalidatePath("/club/shop");
    return { ok: true };
  } catch (error) { console.error("[club-shop] stock adjustment failed", { operation: "adjust_inventory" }); return { ok: false, error: "Stock couldn’t be updated." }; }
}

export async function recordStockRemovalAction(input: { organisationId: string; locationId: string; productId: string; quantity: number; reason: string; note?: string; idempotencyKey?: string }): Promise<{ ok: true } | { ok: false; error: string }> {
  try { const value = await context(input.organisationId); const key = input.idempotencyKey?.trim() || crypto.randomUUID(); if (!value || !(await value.repository.hasCapability(value.organisation.id, value.userId, "commerce.stock_remove")) || !input.locationId || !input.productId || !Number.isInteger(input.quantity) || input.quantity < 1 || !input.reason.trim()) return { ok: false, error: "Check the removal details and your permission." }; const { error } = await (await serverSupabase()).rpc("club_record_stock_removal", { p_organisation_id: value.organisation.id, p_location_id: input.locationId, p_product_id: input.productId, p_quantity: input.quantity, p_reason: input.reason, p_note: input.note?.trim() || null, p_idempotency_key: key }); if (error) return { ok: false, error: "Stock could not be removed." }; revalidatePath("/club/shop"); return { ok: true }; } catch { return { ok: false, error: "Stock could not be removed." }; }
}

export async function receiveDeliveryAction(input: { organisationId: string; locationId: string; supplierName?: string; supplierReference?: string; receivedAt?: string; notes?: string; lines: Array<{ productId: string; quantityReceived: number; unitCost?: string }> }): Promise<{ ok: true } | { ok: false; error: string }> {
  try { const value = await context(input.organisationId); if (!value || !(await locationAuthorized(input.organisationId, input.locationId)) || !(await value.repository.hasCapability(value.organisation.id, value.userId, "supplier.receive"))) return { ok: false, error: "You don’t have permission to receive deliveries." }; if (!input.locationId || !input.lines.length || input.lines.some(line => !Number.isInteger(line.quantityReceived) || line.quantityReceived <= 0 || line.unitCost !== undefined && parseMinorUnits(line.unitCost) === undefined)) return { ok: false, error: "Add a venue and at least one valid delivery line." }; await value.repository.receiveInventoryDelivery({ organisationId: value.organisation.id, locationId: input.locationId, supplierName: input.supplierName, supplierReference: input.supplierReference, receivedAt: input.receivedAt, notes: input.notes, lines: input.lines.map(line => ({ productId: line.productId, quantityReceived: line.quantityReceived, ...(line.unitCost?.trim() ? { unitCostMinor: parseMinorUnits(line.unitCost)! } : {}) })), idempotencyKey: crypto.randomUUID() }); revalidatePath("/club/shop"); return { ok: true }; } catch { return { ok: false, error: "Delivery couldn’t be received." }; }
}

export async function saveCatalogueProductAction(input: { organisationId: string; id?: string; name: string; brand?: string; category?: string; price: string; costPrice?: string; barcode?: string; sku?: string; stockTracked: boolean; active: boolean; mediaUrl?: string; channels: Array<"pos"|"online">; unitLabel: string; sourceProductId?: string; unitsPerSource: string; serviceProduct: boolean; serviceCredits: string; serviceValidityDays: string; stripeMerchantEntity?: "unconfigured" | "madhouse_products_services"; stripeProductId?: string; stripePriceId?: string }): Promise<{ ok: true; productName: string } | { ok: false; error: string }> {
  try {
    const value = await context(input.organisationId); const priceMinor = parseMinorUnits(input.price); const costPriceMinor = input.costPrice?.trim() ? parseMinorUnits(input.costPrice) : undefined;
    if (!value || !(await value.repository.hasCapability(value.organisation.id, value.userId, "commerce.pricing_manage"))) return { ok: false, error: "Catalogue editing is limited to Club administrators." };
    const credits = input.serviceCredits.trim() ? Number(input.serviceCredits) : undefined; const validity = input.serviceValidityDays.trim() ? Number(input.serviceValidityDays) : undefined; const units = input.unitsPerSource.trim() ? Number(input.unitsPerSource) : undefined;
    const merchantEntity = input.stripeMerchantEntity === "madhouse_products_services" ? input.stripeMerchantEntity : null;
    const stripeProductId = input.stripeProductId?.trim() || null; const stripePriceId = input.stripePriceId?.trim() || null;
    if (!input.name.trim() || priceMinor === undefined || costPriceMinor === undefined && input.costPrice?.trim() || !input.channels.length || !input.unitLabel.trim() || input.unitLabel.length>40 || (input.serviceProduct && input.stockTracked) || credits !== undefined && (!Number.isInteger(credits)||credits<1) || validity !== undefined && (!Number.isInteger(validity)||validity<1) || units !== undefined && (!Number.isInteger(units)||units<1) || Boolean(input.sourceProductId)!==Boolean(units) || merchantEntity && (!/^prod_[A-Za-z0-9]+$/.test(stripeProductId ?? "") || !/^price_[A-Za-z0-9]+$/.test(stripePriceId ?? "")) || !merchantEntity && (stripeProductId || stripePriceId)) return { ok: false, error: "Check the price, sales channels, sellable unit, service details and confirmed Stripe product routing." };
    const product = await value.repository.saveCommerceProduct({ id: input.id, organisationId: value.organisation.id, name: input.name.trim(), brand: input.brand?.trim() || undefined, category: input.category?.trim() || undefined, sellPriceMinor: priceMinor, ...(costPriceMinor !== undefined ? { costPriceMinor } : {}), currency: "GBP", barcode: input.barcode?.trim() || undefined, sku: input.sku?.trim() || undefined, stockTracked: input.serviceProduct ? false : input.stockTracked, active: input.active, salesChannels: input.channels, unitLabel: input.unitLabel.trim(), sourceProductId: input.sourceProductId, unitsPerSource: units, isServiceProduct: input.serviceProduct, serviceCreditQuantity: credits, serviceValidityDays: validity, ...(input.mediaUrl?.trim() ? { media: { url: input.mediaUrl.trim() } } : {}) });
    const client = await serverSupabase();
    const { error: routeError } = await client.rpc("club_set_commerce_stripe_route", { p_organisation_id: value.organisation.id, p_product_id: product.id, p_merchant_entity: merchantEntity, p_stripe_product_id: stripeProductId, p_stripe_price_id: stripePriceId });
    if (routeError) return { ok: false, error: "Product was saved, but its Stripe ownership route could not be updated. The previous route remains in effect." };
    await value.repository.appendAuditEvent({ organisationId: value.organisation.id, action: input.id ? "catalogue.product_updated" : "catalogue.product_created", targetType: "commerce_product", targetId: product.id });
    revalidatePath("/club/shop"); return { ok: true, productName: product.name };
  } catch (error) { console.error("[club-shop] catalogue save failed", { operation: "save_commerce_product" }); const failure=error as {operation?:unknown;code?:unknown}; return { ok: false, error: failure.operation==="save_commerce_product"&&failure.code==="FAILED"?"Product setup is temporarily unavailable. Existing products and sales are unaffected; try again later.":"Product couldn’t be saved." }; }
}

export async function lookupBarcodeAction(barcode: string) { const normalized = normalizeBarcode(barcode); if (!normalized) return { ok: false as const, error: "Enter an 8–14 digit barcode." }; const candidate = await new OpenFoodFactsBarcodeProvider().lookup(normalized); return candidate ? { ok: true as const, candidate } : { ok: false as const, error: "Couldn’t identify this product online. You can still add it manually." }; }

export async function importSupplierCatalogueAction(input: { organisationId: string; supplierName: string; fileName: string; rows: unknown[] }): Promise<{ ok: true; created: number; updated: number } | { ok: false; error: string }> {
  try {
    const value = await context(input.organisationId);
    if (!value || !(await value.repository.hasCapability(value.organisation.id, value.userId, "supplier.catalogue_manage"))) return { ok: false, error: "You don’t have permission to import supplier products." };
    if (/^active sports(?: nutrition)?$/i.test(input.supplierName.trim())) return { ok: false, error: "Use the reviewed Active Sports import in Products & Pricing." };
    if (!Array.isArray(input.rows) || !input.supplierName.trim() || input.supplierName.length > 160 || input.rows.length > 10000) return { ok: false, error: "Check the supplier name and import size." };
    const safe = input.rows.filter((row): row is Record<string, unknown> => Boolean(row && typeof row === "object")).map(row => ({ supplierSku: typeof row.supplierSku === "string" ? row.supplierSku.trim().slice(0, 160) : "", barcode: typeof row.barcode === "string" ? row.barcode.replace(/\s/g, "").slice(0, 32) : "", brand: typeof row.brand === "string" ? row.brand.trim().slice(0, 120) : "", name: typeof row.name === "string" ? row.name.trim().slice(0, 240) : "", variant: typeof row.variant === "string" ? row.variant.trim().slice(0, 160) : "", size: typeof row.size === "string" ? row.size.trim().slice(0, 80) : "", description: typeof row.description === "string" ? row.description.slice(0, 2000) : "", category: typeof row.category === "string" ? row.category.trim().slice(0, 120) : "", wholesaleCostMinor: Number.isInteger(row.wholesaleCostMinor) && Number(row.wholesaleCostMinor) >= 0 ? row.wholesaleCostMinor : undefined, rrpMinor: Number.isInteger(row.rrpMinor) && Number(row.rrpMinor) >= 0 ? row.rrpMinor : undefined, availability: Number.isInteger(Number(row.availability)) && Number(row.availability) >= 0 ? Number(row.availability) : undefined, imageUrl: typeof row.imageUrl === "string" ? row.imageUrl.slice(0, 1000) : "", supplierUrl: typeof row.supplierUrl === "string" ? row.supplierUrl.slice(0, 1000) : "", discontinued: row.discontinued === true }));
    if (safe.length !== input.rows.length || safe.some(row => !row.name || row.barcode && !/^\d{8,18}$/.test(row.barcode))) return { ok: false, error: "One or more supplier rows is invalid." };
    const client = await serverSupabase();
    const durableRows = safe.map(row => ({ ...row, parentKey: row.name.toLowerCase(), flavour: row.variant, availabilityStatus: typeof row.availability === "number" ? row.availability > 0 ? "available" : "unavailable" : "unknown", sourceUrl: row.supplierUrl, parentImageUrl: row.imageUrl, variantImageUrl: row.imageUrl }));
    let { data, error } = await client.rpc("club_import_supplier_catalogue_v2", { p_organisation_id: value.organisation.id, p_supplier_name: input.supplierName, p_file_name: input.fileName, p_rows: durableRows, p_reconcile: false });
    if (error) ({ data, error } = await client.rpc("club_import_supplier_catalogue", { p_organisation_id: value.organisation.id, p_supplier_name: input.supplierName, p_file_name: input.fileName, p_rows: safe }));
    if (error) return { ok: false, error: "Supplier catalogue could not be imported." };
    revalidatePath("/club/shop"); return { ok: true, created: Number(data?.created ?? 0), updated: Number(data?.updated ?? 0) };
  } catch { return { ok: false, error: "Supplier catalogue could not be imported." }; }
}
