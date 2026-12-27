import { randomUUID } from "node:crypto";
import { adminSupabase } from "@/lib/supabase-admin";
import { deriveMemberInvitationToken, hashMemberInvitationToken, validInvitationSecret } from "@/lib/madhouse-member-invitation-token";
import { madhouseInvitationDeliveryMode } from "@/lib/madhouse-acceptance";
import { madhouseCustomerEmailAvailable } from "@/lib/notification-provider";
import { nudgeNotificationWorker } from "@/lib/notification-nudge";

/** Queues an activation invite only for the distinct, paid second holder. */
export async function queueMadhouseCoupleInvitation(requestId: string) {
  const admin = adminSupabase();
  const { data: target, error: targetError } = await admin.rpc("club_get_madhouse_join_coparticipant_invitation_target", { p_request_id: requestId });
  if (targetError) throw new Error("Couples invitation target could not be checked");
  const value = target && typeof target === "object" ? target as Record<string, unknown> : {};
  if (value.state !== "invitation_required") return;
  const secret = process.env.R12_MADHOUSE_MEMBER_INVITATION_TOKEN_SECRET;
  if (!secret || !validInvitationSecret(secret) || !madhouseInvitationDeliveryMode().enabled || !madhouseCustomerEmailAvailable()) {
    throw new Error("Couples member invitation delivery is not configured");
  }
  const invitationId = randomUUID();
  const token = deriveMemberInvitationToken(invitationId, secret);
  const { error } = await admin.rpc("club_queue_madhouse_paid_couple_invitation", {
    p_request_id: requestId, p_invitation_id: invitationId, p_token_hash: hashMemberInvitationToken(token),
  });
  if (error) throw new Error("Couples member invitation could not be queued");
  nudgeNotificationWorker();
}
