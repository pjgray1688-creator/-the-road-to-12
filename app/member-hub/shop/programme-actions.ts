"use server";
import { serverSupabase } from "@/lib/supabase-server";
import { adminSupabase } from "@/lib/supabase-admin";
import { createPayPalOrder, isPayPalPayIn3Enabled, readPayPalProviderConfig } from "@/lib/paypal-provider";
import { siteUrl } from "@/lib/site-url";

export async function startMadhouseTransformationPayPalAction(input: { organisationId: string; idempotencyKey: string }) {
  try {
    if (input.organisationId !== "fa44592a-1593-4ad3-a621-63a4a4bcbceb" || !isPayPalPayIn3Enabled()) return { ok: false as const, error: "PayPal checkout is not available for this programme right now." };
    const config = readPayPalProviderConfig(); const session = await serverSupabase(); const { data: { user } } = await session.auth.getUser();
    if (!user?.email_confirmed_at) return { ok: false as const, error: "Sign in with a confirmed R12 account to continue." };
    const { data, error } = await session.rpc("club_prepare_madhouse_transformation_paypal", { p_idempotency_key: input.idempotencyKey });
    if (error || !data || typeof data !== "object") return { ok: false as const, error: "PayPal Pay in 3 is unavailable for this programme." };
    const order = data as Record<string, unknown>; const orderId = String(order.id ?? ""); const amountMinor = Number(order.amount_minor); const merchantId = String(order.merchant_account_id ?? "");
    if (!orderId || !Number.isSafeInteger(amountMinor) || amountMinor <= 0 || !merchantId) return { ok: false as const, error: "PayPal checkout could not be prepared." };
    let providerOrder;
    if (typeof order.provider_order_id === "string" && typeof order.provider_approval_url === "string") {
      const { retrievePayPalOrder } = await import("@/lib/paypal-provider"); providerOrder = await retrievePayPalOrder(order.provider_order_id);
    } else {
      providerOrder = await createPayPalOrder({ orderId, merchantId, amountMinor, currency: "GBP", description: "Madhouse 10 Week Transformation Programme",
        returnUrl: `${siteUrl()}/api/member-hub/shop/paypal/complete`, cancelUrl: `${siteUrl()}/api/member-hub/shop/paypal/cancel` });
    }
    if (providerOrder.status === "APPROVED" || providerOrder.status === "COMPLETED") return { ok: false as const, error: "PayPal is confirming this payment. Refresh your shop orders shortly." };
    const url = providerOrder.links?.find(link => link.rel === "approve")?.href ?? providerOrder.links?.find(link => link.rel === "payer-action")?.href;
    if (!url || !/^https:\/\/(www\.paypal\.com|www\.sandbox\.paypal\.com)\//.test(url)) return { ok: false as const, error: "PayPal did not provide a secure approval link." };
    const stored = await adminSupabase().rpc("club_store_paypal_pay_in_3_order", { p_order_id: orderId, p_provider_order_id: providerOrder.id, p_approval_url: url });
    if (stored.error) return { ok: false as const, error: "PayPal checkout could not be linked securely." };
    void config;
    return { ok: true as const, url };
  } catch { return { ok: false as const, error: "PayPal checkout could not be started." }; }
}
