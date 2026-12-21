"use server";

import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { resolveClubOperationalContext } from "@/lib/club-server-context";
import { hashMemberInvitationToken, deriveMemberInvitationToken, validInvitationSecret, verifyPresentedMemberInvitationToken } from "@/lib/madhouse-member-invitation-token";
import { deliverNotification, madhouseCustomerEmailAvailable } from "@/lib/notification-provider";
import { nudgeNotificationWorker } from "@/lib/notification-nudge";
import { adminSupabase } from "@/lib/supabase-admin";
import { serverSupabase } from "@/lib/supabase-server";
import { madhouseServerOrganisationId } from "@/lib/madhouse-server-tenant";
import { isMadhouseAcceptanceRecipient, madhouseInvitationDeliveryMode } from "@/lib/madhouse-acceptance";

const INVITATION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
async function currentInvitation(invitationId: string, token: string) {
  const tenantOrganisationId = madhouseServerOrganisationId();
  if (!tenantOrganisationId || !INVITATION_ID.test(invitationId) || !/^[a-f0-9]{64}$/i.test(token)) return null;
  const admin = adminSupabase();
  const { data, error } = await admin.from("club_madhouse_member_activation_invitations")
    .select("id,organisation_id,invited_email,token_hash,status,expires_at")
    .eq("id", invitationId).eq("organisation_id", tenantOrganisationId).maybeSingle();
  if (error || !data || !["queued", "sent"].includes(data.status) || Date.parse(data.expires_at) <= Date.now()
    || !verifyPresentedMemberInvitationToken(token, data.token_hash)) return null;
  const email = typeof data.invited_email === "string" ? data.invited_email.trim().toLowerCase() : "";
  if (!email || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return null;
  return { email };
}

export async function validateMadhouseMemberInvitationAction(input: { invitationId: string; token: string }) {
  try {
    const invitation = await currentInvitation(input.invitationId, input.token);
    if (!invitation) return { ok: false as const };
    const [local, domain] = invitation.email.split("@");
    return { ok: true as const, maskedEmail: `${local.slice(0, 1)}••••@${domain}` };
  } catch {
    return { ok: false as const };
  }
}

async function authorised(organisationId: string) {
  const tenantOrganisationId = madhouseServerOrganisationId();
  if (!tenantOrganisationId || organisationId !== tenantOrganisationId) return { error: "The Madhouse organisation is not available in this environment." } as const;
  const client = await serverSupabase();
  const { data: { user } } = await client.auth.getUser();
  if (!user) return { error: "Sign in with an authorised management account." } as const;
  const context = await resolveClubOperationalContext(client, user.id, tenantOrganisationId);
  if (!context || context.organisation.id !== tenantOrganisationId
    || !["owner", "gym_admin"].includes(context.role)
    || !(await context.repository.hasCapability(context.organisation.id, user.id, "members.link_account"))) {
    return { error: "Only authorised Madhouse management can manage member invitations." } as const;
  }
  return { client, user, context } as const;
}

function invitationDeliveryReady(secret: string | undefined) {
  return madhouseInvitationDeliveryMode().enabled
    && validInvitationSecret(secret)
    && Boolean(process.env.R12_NOTIFICATION_WORKER_SECRET?.trim() || process.env.CRON_SECRET?.trim())
    && madhouseCustomerEmailAvailable();
}

export async function sendMadhouseMemberInvitationsAction(input: { organisationId: string; customerIds: string[] }) {
  try {
    const access = await authorised(input.organisationId);
    if ("error" in access) return { ok: false as const, error: access.error };
    const secret = process.env.R12_MADHOUSE_MEMBER_INVITATION_TOKEN_SECRET;
    if (!invitationDeliveryReady(secret) || !secret) return { ok: false as const, error: "Invitation delivery is not configured. No invitations were queued." };
    const customerIds = [...new Set(input.customerIds.filter(value => /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)))].slice(0, 250);
    if (!customerIds.length) return { ok: false as const, error: "There are no eligible members to invite." };
    const mode = madhouseInvitationDeliveryMode();
    if (mode.acceptanceOnly) {
      const { data: selectedCustomers, error: selectedError } = await adminSupabase().from("club_customers")
        .select("id,email,acceptance_test").eq("organisation_id", access.context.organisation.id).in("id", customerIds);
      if (selectedError || !Array.isArray(selectedCustomers)) return { ok: false as const, error: "The controlled test recipient could not be verified. No invitation was queued." };
      const allowed = selectedCustomers.filter(customer => customer.acceptance_test === true
        && isMadhouseAcceptanceRecipient(typeof customer.email === "string" ? customer.email : null)).map(customer => String(customer.id));
      if (!allowed.length || allowed.length !== customerIds.length) return { ok: false as const, error: "Acceptance mode permits invitations only to approved, marked synthetic test members. No invitation was queued." };
      customerIds.splice(0, customerIds.length, ...allowed);
    }
    const { data: preview, error: previewError } = await access.client.rpc("club_preview_madhouse_member_activation_invitations", { p_organisation_id: access.context.organisation.id });
    if (previewError || !preview || typeof preview !== "object") return { ok: false as const, error: "Eligibility changed or could not be checked. Refresh the preview; no invitations were queued." };
    const rows = (preview as { members?: Array<{ customer_id?: string; sendable?: boolean }> }).members ?? [];
    const sendable = new Set(rows.filter(row => row.sendable === true && typeof row.customer_id === "string").map(row => row.customer_id!));
    const selected = customerIds.filter(id => sendable.has(id));
    if (!selected.length) return { ok: false as const, error: "No selected member is currently eligible. Refresh the preview." };
    const entries = selected.map(customerId => {
      const invitationId = randomUUID();
      const token = deriveMemberInvitationToken(invitationId, secret);
      return { customerId, invitationId, tokenHash: hashMemberInvitationToken(token) };
    });
    const { data, error } = await access.client.rpc("club_queue_madhouse_member_activation_invitations", { p_organisation_id: access.context.organisation.id, p_entries: entries });
    if (error || !data || typeof data !== "object") {
      if (error) console.error("[club-member-invitations] queue RPC failed", { code: error.code ?? "unknown", organisationId: access.context.organisation.id });
      const message = error?.code === "54000" ? "The daily invitation limit has been reached. No new invitations were queued."
        : error?.code === "PGRST202" ? "The invitation queue database function is unavailable in the current schema cache. No invitations were queued; ask an administrator to refresh the Club database API."
        : error?.code === "42501" ? "Your permission or current campaign eligibility does not allow this invitation. No invitations were queued."
        : error?.code === "23505" ? "An invitation already exists for one or more selected members. Refresh the preview before retrying."
        : "The invitation batch could not be queued. No invitations were queued; refresh the preview and try again.";
      return { ok: false as const, error: message };
    }
    const summary = data as { queued?: number; skipped?: number };
    if (Number(summary.queued ?? 0) > 0) nudgeNotificationWorker();
    revalidatePath("/club/members/activation");
    return { ok: true as const, queued: Number(summary.queued ?? 0), skipped: Number(summary.skipped ?? 0) };
  } catch {
    return { ok: false as const, error: "The invitation batch could not be queued. No membership or billing records were changed." };
  }
}

export async function redeemMadhouseMemberInvitationAction(input: { invitationId: string; token: string }) {
  try {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(input.invitationId) || !/^[a-f0-9]{64}$/i.test(input.token)) return { ok: false as const, state: "not_accepted" as const };
    const client = await serverSupabase();
    const { data: { user } } = await client.auth.getUser();
    if (!user) return { ok: false as const, state: "sign_in_required" as const };
    if (!user.email_confirmed_at) return { ok: false as const, state: "email_verification_required" as const };
    const invitation = await currentInvitation(input.invitationId, input.token);
    if (!invitation) return { ok: false as const, state: "not_accepted" as const };
    const tokenHash = hashMemberInvitationToken(input.token);
    const { data, error } = await client.rpc("club_redeem_madhouse_member_activation_invitation", { p_invitation_id: input.invitationId, p_token_hash: tokenHash });
    if (error || !data || typeof data !== "object") {
      if (error) console.error("[club-member-invitation] redemption RPC failed", { code: error.code ?? "unknown" });
      return { ok: false as const, state: "not_accepted" as const };
    }
    const state = (data as { state?: string }).state;
    if (state === "linked" || state === "already_linked") {
      revalidatePath("/member-hub", "layout");
      return { ok: true as const, state: "linked" as const };
    }
    return { ok: false as const, state: state === "staff_verification_required" ? "staff_verification_required" as const : state === "account_mismatch" ? "account_mismatch" as const : "not_accepted" as const };
  } catch {
    return { ok: false as const, state: "not_accepted" as const };
  }
}
