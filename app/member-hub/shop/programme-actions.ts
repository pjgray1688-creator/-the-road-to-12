"use server";
import { serverSupabase } from "@/lib/supabase-server";

export async function requestMadhouseTransformationPayPalAction(input: { organisationId: string; idempotencyKey: string }) {
  try {
    if (input.organisationId !== "fa44592a-1593-4ad3-a621-63a4a4bcbceb") return { ok: false as const, error: "PayPal requests are available only for the Madhouse programme." };
    const client = await serverSupabase(); const { data: { user } } = await client.auth.getUser();
    if (!user?.email_confirmed_at) return { ok: false as const, error: "Sign in with your confirmed R12 account to continue." };
    const { data, error } = await client.rpc("club_request_madhouse_transformation_paypal", { p_idempotency_key: input.idempotencyKey });
    if (error || !data || typeof data !== "object") return { ok: false as const, error: "The PayPal request could not be saved. No payment was taken." };
    const request = data as Record<string, unknown>;
    if (typeof request.request_reference !== "string") return { ok: false as const, error: "The request reference could not be confirmed. No payment was taken." };
    return { ok: true as const, reference: request.request_reference, amountMinor: Number(request.amount_minor), duplicate: request.duplicate === true };
  } catch { return { ok: false as const, error: "The PayPal request could not be saved. No payment was taken." }; }
}
