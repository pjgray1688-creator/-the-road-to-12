"use server";

import { createHmac, randomUUID } from "node:crypto";
import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { resolveClubOperationalContext } from "@/lib/club-server-context";
import { hashMemberInvitationToken, deriveMemberInvitationToken, validInvitationSecret, verifyMemberInvitationToken } from "@/lib/madhouse-member-invitation-token";
import { deliverNotification, madhouseCustomerEmailAvailable } from "@/lib/notification-provider";
import { nudgeNotificationWorker } from "@/lib/notification-nudge";
import { adminSupabase } from "@/lib/supabase-admin";
import { authPasswordIssueMessage, validateAuthPassword } from "@/lib/auth-password-policy";
import { serverSupabase } from "@/lib/supabase-server";
import { madhouseServerOrganisationId } from "@/lib/madhouse-server-tenant";
import { isMadhouseAcceptanceRecipient, madhouseInvitationDeliveryMode } from "@/lib/madhouse-acceptance";

const INVITATION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const OTP = /^\d{6}$/;

async function currentInvitation(invitationId: string, token: string) {
  const secret = process.env.R12_MADHOUSE_MEMBER_INVITATION_TOKEN_SECRET;
  const tenantOrganisationId = madhouseServerOrganisationId();
  if (!tenantOrganisationId || !INVITATION_ID.test(invitationId) || !/^[a-f0-9]{64}$/i.test(token) || !validInvitationSecret(secret)) return null;
  const admin = adminSupabase();
  const { data, error } = await admin.from("club_madhouse_member_activation_invitations")
    .select("id,organisation_id,invited_email,token_hash,status,expires_at")
    .eq("id", invitationId).eq("organisation_id", tenantOrganisationId).maybeSingle();
  if (error || !data || !["queued", "sent"].includes(data.status) || Date.parse(data.expires_at) <= Date.now()
    || !verifyMemberInvitationToken(invitationId, secret, data.token_hash)) return null;
  const email = typeof data.invited_email === "string" ? data.invited_email.trim().toLowerCase() : "";
  if (!email || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return null;
  return { email };
}

function escapeHtml(value: string) { return value.replace(/[&<>\"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" })[char]!); }

export async function requestMadhouseMemberActivationOtpAction(input: { invitationId: string; token: string; accountType: "existing" | "new"; password?: string }) {
  try {
    const invitation = await currentInvitation(input.invitationId, input.token);
    if (!invitation) return { ok: false as const, error: "This invitation could not be verified. Reopen the original email or contact Madhouse staff." };
    if (input.accountType !== "existing" && input.accountType !== "new") return { ok: false as const, error: "Choose an R12 account option to continue." };
    if (input.accountType === "new") {
      if (typeof input.password !== "string") return { ok: false as const, error: "Choose a password for your new R12 account." };
      const passwordIssue = validateAuthPassword(input.password);
      if (passwordIssue) return { ok: false as const, error: authPasswordIssueMessage(passwordIssue) };
    }
    if (process.env.R12_EMAIL_PROVIDER !== "smtp" || !madhouseCustomerEmailAvailable()) return { ok: false as const, error: "Email verification is temporarily unavailable. Please try again later." };
    const client = await serverSupabase();
    const { data: { user } } = await client.auth.getUser();
    if (user && user.email?.trim().toLowerCase() !== invitation.email) return { ok: false as const, error: "Sign out of the other R12 account, then reopen this invitation." };
    const requestHeaders = await headers();
    const clientIp = requestHeaders.get("x-real-ip")?.trim() ?? "";
    const throttleSecret = process.env.R12_MADHOUSE_JOIN_OTP_RATE_LIMIT_SECRET ?? "";
    if (!clientIp || clientIp.length > 128 || Buffer.byteLength(throttleSecret, "utf8") < 32) return { ok: false as const, error: "Email verification is temporarily unavailable. Please try again later." };
    const digest = (scope: "email" | "ip", value: string) => createHmac("sha256", throttleSecret).update(`${scope}:${value}`).digest("hex");
    const admin = adminSupabase();
    const { data: allowed, error: throttleError } = await admin.rpc("club_consume_madhouse_join_otp_rate_limit", { p_email_digest: digest("email", invitation.email), p_ip_digest: digest("ip", clientIp) });
    if (throttleError || typeof allowed !== "boolean") return { ok: false as const, error: "Email verification is temporarily unavailable. Please try again later." };
    if (!allowed) return { ok: false as const, error: "Too many verification code requests. Please wait before trying again." };
    const generated = input.accountType === "existing"
      ? await admin.auth.admin.generateLink({ type: "magiclink", email: invitation.email })
      : await admin.auth.admin.generateLink({ type: "signup", email: invitation.email, password: input.password!, options: { data: { origin_app: "madhouse", auth_return_to: `/member-hub/activate?invitation=${encodeURIComponent(input.invitationId)}` } } });
    const otp = generated.data?.properties?.email_otp;
    if (generated.error || !otp || !/^\d{6}$/.test(otp)) return { ok: false as const, error: "We couldn’t prepare the verification email. Check your R12 account choice and try again." };
    const delivery = await deliverNotification({
      id: `madhouse-member-activation-otp-${input.invitationId}-${randomUUID()}`, recipientEmail: invitation.email,
      sender: "apparel", senderName: "Madhouse Gym", senderAddress: "contact@madhousegym.online",
      replyTo: { address: "contact@madhousegym.online", name: "Madhouse Gym" }, subject: "Your Madhouse membership activation code",
      text: `Enter this six-digit code on the R12 activation page to securely connect your existing Madhouse membership:\n\n${otp}\n\nThe code expires soon. If you did not request it, you can ignore this email. No payment or new membership is involved.\n\nMadhouse Gym`,
      html: `<div style="font-family:Arial,sans-serif;color:#211b28;max-width:560px;margin:auto"><p style="color:#7544a5;font-weight:bold">MADHOUSE GYM</p><h1>Connect your existing membership</h1><p>Enter this six-digit code on the R12 activation page:</p><p style="font-size:32px;letter-spacing:8px;font-weight:bold">${escapeHtml(otp)}</p><p>The code expires soon. If you did not request it, ignore this email. No payment or new membership is involved.</p></div>`,
    });
    if (!delivery.ok) return { ok: false as const, error: "We couldn’t deliver the verification email. Please try again later." };
    return { ok: true as const };
  } catch {
    return { ok: false as const, error: "Email verification could not be started. Please try again later." };
  }
}

export async function verifyMadhouseMemberActivationOtpAction(input: { invitationId: string; token: string; accountType: "existing" | "new"; code: string }) {
  try {
    if (!OTP.test(input.code)) return { ok: false as const, state: "invalid_code" as const };
    const invitation = await currentInvitation(input.invitationId, input.token);
    if (!invitation || (input.accountType !== "existing" && input.accountType !== "new")) return { ok: false as const, state: "not_accepted" as const };
    const client = await serverSupabase();
    const { data: current } = await client.auth.getUser();
    if (current.user && current.user.email?.trim().toLowerCase() !== invitation.email) return { ok: false as const, state: "account_mismatch" as const };
    const verified = await client.auth.verifyOtp({ email: invitation.email, token: input.code, type: input.accountType === "existing" ? "magiclink" : "signup" });
    if (verified.error || !verified.data.user || !verified.data.user.email_confirmed_at || verified.data.user.email?.trim().toLowerCase() !== invitation.email) return { ok: false as const, state: "invalid_code" as const };
    const { data, error } = await client.rpc("club_redeem_madhouse_member_activation_invitation", { p_invitation_id: input.invitationId, p_token_hash: hashMemberInvitationToken(input.token) });
    if (error || !data || typeof data !== "object") return { ok: false as const, state: "not_accepted" as const };
    const state = (data as { state?: string }).state;
    if (state === "linked" || state === "already_linked") {
      revalidatePath("/member-hub", "layout");
      return { ok: true as const, state: "linked" as const };
    }
    return { ok: false as const, state: state === "staff_verification_required" ? "staff_verification_required" as const : "not_accepted" as const };
  } catch { return { ok: false as const, state: "not_accepted" as const }; }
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
    if (error || !data || typeof data !== "object") return { ok: false as const, error: error?.code === "54000" ? "The daily invitation limit has been reached. No new invitations were queued." : "The invitation batch could not be queued. Refresh the preview and try again." };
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
    const tokenHash = hashMemberInvitationToken(input.token);
    const { data, error } = await client.rpc("club_redeem_madhouse_member_activation_invitation", { p_invitation_id: input.invitationId, p_token_hash: tokenHash });
    if (error || !data || typeof data !== "object") return { ok: false as const, state: "not_accepted" as const };
    const state = (data as { state?: string }).state;
    if (state === "linked" || state === "already_linked") {
      revalidatePath("/member-hub", "layout");
      return { ok: true as const, state: "linked" as const };
    }
    return { ok: false as const, state: state === "staff_verification_required" ? "staff_verification_required" as const : "not_accepted" as const };
  } catch {
    return { ok: false as const, state: "not_accepted" as const };
  }
}
