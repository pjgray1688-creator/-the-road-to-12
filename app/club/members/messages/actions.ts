"use server";
import { revalidatePath } from "next/cache";
import { serverSupabase } from "@/lib/supabase-server";
import { resolveClubOperationalContext } from "@/lib/club-server-context";
import { broadcastDeliveryCounts, validDirectMessage } from "@/lib/club-member-messaging-policy";

async function authorised(orgId: string) {
  const client = await serverSupabase(); const { data: { user } } = await client.auth.getUser();
  if (!user) return null;
  const context = await resolveClubOperationalContext(client, user.id, orgId);
  return context?.navigation.memberMessages ? { client, context } : null;
}
export async function previewMemberBroadcast(input: { organisationId: string; audience: "all" | "venue" | "selected"; locationId?: string; customerIds: string[]; includeEmail: boolean }) {
  const value = await authorised(input.organisationId); if (!value) return { ok: false as const, error: "Message Members access is not available." };
  const { data, error } = await value.client.rpc("club_preview_madhouse_member_broadcast", { p_organisation_id: input.organisationId, p_audience: input.audience, p_location_id: input.locationId ?? null, p_customer_ids: input.customerIds, p_include_email: input.includeEmail });
  if (error || !data) return { ok: false as const, error: "Recipient preview could not be loaded." };
  const preview = data as { count?: unknown; member_app_count?: unknown; email_only_count?: unknown; include_email?: unknown; recipients?: unknown };
  if (typeof preview.count !== "number" || typeof preview.member_app_count !== "number" || typeof preview.email_only_count !== "number" || preview.include_email !== input.includeEmail || !Array.isArray(preview.recipients)) return { ok: false as const, error: "The current message delivery breakdown is unavailable. Do not send until the messaging migration is applied." };
  const recipientRows = preview.recipients as Array<Record<string, unknown>>;
  if (recipientRows.some(row => typeof row.customer_id !== "string" || typeof row.name !== "string" || !["in_app", "email_only"].includes(String(row.channel)) || (row.home_location_id !== null && typeof row.home_location_id !== "string"))) return { ok: false as const, error: "The recipient preview is incomplete. Refresh it before sending." };
  const counts = broadcastDeliveryCounts(recipientRows.map(row => ({ customer_id: String(row.customer_id), user_id: row.channel === "in_app" ? "linked" : null })));
  if (counts.total !== preview.count || counts.memberAppAndEmail !== preview.member_app_count || counts.emailOnly !== preview.email_only_count) return { ok: false as const, error: "Recipient channel totals do not match the preview. Refresh before sending." };
  const safeRecipients = recipientRows.map(row => ({ customer_id: String(row.customer_id), name: String(row.name), home_location_id: typeof row.home_location_id === "string" ? row.home_location_id : null, channel: row.channel as "in_app" | "email_only" }));
  return { ok: true as const, data: { count: preview.count, member_app_count: preview.member_app_count, email_only_count: preview.email_only_count, include_email: input.includeEmail, recipients: safeRecipients } };
}
export async function sendMemberBroadcast(input: { organisationId: string; audience: "all" | "venue" | "selected"; locationId?: string; customerIds: string[]; title: string; body: string; appPath?: "/member-hub/shop?org=fa44592a-1593-4ad3-a621-63a4a4bcbceb&category=Services" | "/member-hub" | "/member-hub/classes"; includeEmail: boolean }) {
  const value = await authorised(input.organisationId); if (!value) return { ok: false as const, error: "Message Members access is not available." };
  const { data, error } = await value.client.rpc("club_send_madhouse_member_broadcast", { p_organisation_id: input.organisationId, p_audience: input.audience, p_location_id: input.locationId ?? null, p_customer_ids: input.customerIds, p_title: input.title, p_body: input.body, p_app_path: input.appPath ?? null, p_send_email: input.includeEmail });
  if (error || !data) return { ok: false as const, error: "The announcement could not be queued." };
  revalidatePath("/club/members/messages");
  const sent = data as { id?: unknown; recipient_count?: unknown; member_app_count?: unknown; email_only_count?: unknown; email_enabled?: unknown };
  if (typeof sent.id !== "string" || typeof sent.recipient_count !== "number" || typeof sent.member_app_count !== "number" || typeof sent.email_only_count !== "number") return { ok: false as const, error: "The message queue returned an incomplete delivery result." };
  return { ok: true as const, data: { id: sent.id, recipient_count: sent.recipient_count, member_app_count: sent.member_app_count, email_only_count: sent.email_only_count, email_enabled: sent.email_enabled === true } };
}

export type DirectMessage = { id: string; title: string; body: string; created_at: string; state: string; sent_at: string | null; seen_at: string | null; attempts: number; failure_code: string | null; sent_by_me: boolean; email_delivery: "not_sent_in_app_only"; sender_label: string };

export async function sendDirectMemberMessage(input: { organisationId: string; customerId: string; requestId: string; title: string; body: string }) {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(input.requestId) || !validDirectMessage(input.title, input.body)) return { ok: false as const, error: "Enter a title of 3–100 characters and a message of 5–1,500 characters." };
  const value = await authorised(input.organisationId); if (!value) return { ok: false as const, error: "Member messaging is not available." };
  const { data, error } = await value.client.rpc("club_send_madhouse_direct_member_message", { p_organisation_id: input.organisationId, p_customer_id: input.customerId, p_request_id: input.requestId, p_title: input.title, p_body: input.body });
  if (error || !data) {
    const message = error?.message ?? "";
    if (message.includes("no linked R12 account")) return { ok: false as const, error: "This member has no linked R12 account, so an in-app message cannot be sent. No email or text was sent." };
    if (message.includes("ambiguous")) return { ok: false as const, error: "The member’s R12 account link is ambiguous. Resolve the identity before messaging." };
    return { ok: false as const, error: "The message could not be queued. Check the member record and try again." };
  }
  revalidatePath(`/club/members/messages`);
  return { ok: true as const };
}

export async function listDirectMemberMessages(organisationId: string, customerId: string) {
  const value = await authorised(organisationId); if (!value) return { ok: false as const, error: "Member messaging is not available." };
  const { data, error } = await value.client.rpc("club_list_madhouse_direct_member_messages", { p_organisation_id: organisationId, p_customer_id: customerId });
  if (error || !Array.isArray(data)) return { ok: false as const, error: "Conversation history could not be loaded." };
  return { ok: true as const, messages: data as DirectMessage[] };
}
