"use server";
import { serverSupabase } from "@/lib/supabase-server";
import { MADHOUSE_PAYPAL_ORGANISATION_ID, madhousePayPalRequestKind } from "@/lib/madhouse-paypal-basket";

export async function requestMadhousePayPalBasketAction(input: { organisationId: string; productId: string; locationId?: string; idempotencyKey: string }) {
  try {
    if (input.organisationId !== MADHOUSE_PAYPAL_ORGANISATION_ID || !/^[0-9a-f-]{36}$/i.test(input.productId) || (input.locationId && !/^[0-9a-f-]{36}$/i.test(input.locationId)) || !/^[A-Za-z0-9_-]{16,100}$/.test(input.idempotencyKey)) {
      return { ok: false as const, error: "This PayPal request is not valid. Review your basket and try again." };
    }
    const client = await serverSupabase(); const { data: { user } } = await client.auth.getUser();
    if (!user?.email_confirmed_at) return { ok: false as const, error: "Sign in with your confirmed R12 Member account to continue." };
    const { data: offer, error: offerError } = await client.rpc("club_get_madhouse_transformation_offer");
    if (offerError) return { ok: false as const, error: "The programme offer could not be verified. No payment was taken." };
    const productId = String(input.productId);
    const isTransformation = offer && typeof offer === "object" && String((offer as Record<string, unknown>).product_id ?? "") === productId;
    const request = isTransformation
      ? await client.rpc("club_request_madhouse_transformation_paypal", { p_idempotency_key: input.idempotencyKey })
      : input.locationId ? await client.rpc("club_request_madhouse_pt_paypal", { p_product_id: productId, p_location_id: input.locationId, p_idempotency_key: input.idempotencyKey }) : { data: null, error: new Error("An active gym location is required for PT packages.") };
    if (request.error || !request.data || typeof request.data !== "object") return { ok: false as const, error: "The request could not be saved. No payment was taken." };
    const value = request.data as Record<string, unknown>;
    if (typeof value.request_reference !== "string") return { ok: false as const, error: "The request reference could not be confirmed. No payment was taken." };
    const kind = madhousePayPalRequestKind(isTransformation, value);
    const productName = typeof value.product_name === "string" ? value.product_name : kind === "transformation" ? "Madhouse 10 Week Transformation" : "PT package";
    return { ok: true as const, reference: value.request_reference, amountMinor: Number(value.amount_minor), productName,
      message: `PayPal payment-link request saved for ${productName}. No payment has been taken. Keenan will be in touch with a PayPal link, subject to PayPal approval.`, duplicate: value.duplicate === true };
  } catch { return { ok: false as const, error: "The request could not be saved. No payment was taken." }; }
}
