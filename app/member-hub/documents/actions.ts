"use server";
import { revalidatePath } from "next/cache";
import { serverSupabase } from "@/lib/supabase-server";

export async function withdrawStoredHealthAnswers(organisationId: string) {
  const client = await serverSupabase();
  const { data: { user } } = await client.auth.getUser();
  if (!user?.email_confirmed_at) return { ok: false as const, error: "Sign in to manage your health information." };
  const { data, error } = await client.rpc("club_withdraw_madhouse_health_answer_storage", { p_organisation_id: organisationId });
  if (error || !data || typeof data !== "object") return { ok: false as const, error: "Stored screening answers could not be removed. Please try again." };
  revalidatePath("/member-hub/documents");
  return { ok: true as const };
}
