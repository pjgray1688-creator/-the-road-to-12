"use server";
import { revalidatePath } from "next/cache";
import { serverSupabase } from "@/lib/supabase-server";
import { resolveClubOperationalContext } from "@/lib/club-server-context";
export async function assignTransformationCoach(input: { organisationId: string; enrolmentId: string; coachUserId: string }) {
  const client = await serverSupabase(); const { data: { user } } = await client.auth.getUser();
  if (!user) return { ok: false as const, error: "Sign in again to manage programme assignments." };
  const context = await resolveClubOperationalContext(client, user.id, input.organisationId);
  if (!context?.navigation.programmes) return { ok: false as const, error: "Programme management is not permitted." };
  const { error } = await client.rpc("club_assign_madhouse_transformation_coach", { p_organisation_id: input.organisationId, p_enrolment_id: input.enrolmentId, p_coach_user_id: input.coachUserId || null });
  if (error) return { ok: false as const, error: "Coach assignment could not be saved." };
  revalidatePath("/club/programmes/transformation"); return { ok: true as const };
}
