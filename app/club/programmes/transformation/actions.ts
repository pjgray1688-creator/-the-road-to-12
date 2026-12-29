"use server";
import { revalidatePath } from "next/cache";
import { serverSupabase } from "@/lib/supabase-server";
import { resolveClubOperationalContext } from "@/lib/club-server-context";
export async function confirmTransformationPayPal(input: { organisationId: string; requestId: string; paymentReference: string }) {
  const client = await serverSupabase(); const { data: { user } } = await client.auth.getUser();
  if (!user) return { ok: false as const, error: "Sign in again to manage programme assignments." };
  const context = await resolveClubOperationalContext(client, user.id, input.organisationId);
  if (!context?.navigation.programmes) return { ok: false as const, error: "Programme management is not permitted." };
  const { error } = await client.rpc("club_confirm_madhouse_transformation_paypal", { p_request_id: input.requestId, p_payment_reference: input.paymentReference });
  if (error) return { ok: false as const, error: "Verified PayPal payment could not be confirmed. Check the reference and request status." };
  revalidatePath("/club/programmes/transformation"); return { ok: true as const };
}

export async function confirmMadhousePtPayPal(input: { organisationId: string; requestId: string; paymentReference: string }) {
  const client = await serverSupabase(); const { data: { user } } = await client.auth.getUser();
  if (!user) return { ok: false as const, error: "Sign in again to manage PT package requests." };
  const context = await resolveClubOperationalContext(client, user.id, input.organisationId);
  if (!context?.navigation.programmes) return { ok: false as const, error: "Programme management is not permitted." };
  const { error } = await client.rpc("club_confirm_madhouse_pt_paypal", { p_request_id: input.requestId, p_payment_reference: input.paymentReference });
  if (error) return { ok: false as const, error: "Verified PayPal payment could not be confirmed. Check the reference and request status." };
  revalidatePath("/club/programmes/transformation"); revalidatePath("/club/shop");
  return { ok: true as const };
}
