"use server";
import { revalidatePath } from "next/cache";
import { serverSupabase } from "@/lib/supabase-server";
import { resolveClubOperationalContext } from "@/lib/club-server-context";

async function authorised(orgId: string) {
  const client = await serverSupabase(); const { data: { user } } = await client.auth.getUser();
  if (!user) return null;
  const context = await resolveClubOperationalContext(client, user.id, orgId);
  return context?.navigation.memberMessages ? { client, context } : null;
}
export async function previewMemberBroadcast(input: { organisationId: string; audience: "all" | "venue" | "selected"; locationId?: string; customerIds: string[] }) {
  const value = await authorised(input.organisationId); if (!value) return { ok: false as const, error: "Message Members access is not available." };
  const { data, error } = await value.client.rpc("club_preview_madhouse_member_broadcast", { p_organisation_id: input.organisationId, p_audience: input.audience, p_location_id: input.locationId ?? null, p_customer_ids: input.customerIds });
  return error || !data ? { ok: false as const, error: "Recipient preview could not be loaded." } : { ok: true as const, data: data as { count: number; recipients: Array<{ customer_id: string; name: string; home_location_id: string | null }> } };
}
export async function sendMemberBroadcast(input: { organisationId: string; audience: "all" | "venue" | "selected"; locationId?: string; customerIds: string[]; title: string; body: string; appPath: "/member-hub/shop?org=fa44592a-1593-4ad3-a621-63a4a4bcbceb&category=Programmes" | "/member-hub" | "/member-hub/classes" }) {
  const value = await authorised(input.organisationId); if (!value) return { ok: false as const, error: "Message Members access is not available." };
  const { data, error } = await value.client.rpc("club_send_madhouse_member_broadcast", { p_organisation_id: input.organisationId, p_audience: input.audience, p_location_id: input.locationId ?? null, p_customer_ids: input.customerIds, p_title: input.title, p_body: input.body, p_app_path: input.appPath });
  if (error || !data) return { ok: false as const, error: "The announcement could not be queued." };
  revalidatePath("/club/members/messages");
  return { ok: true as const, data: data as { id: string; recipient_count: number } };
}
