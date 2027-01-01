import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { adminSupabase } from "@/lib/supabase-admin";
import { serverSupabase } from "@/lib/supabase-server";
import { createMemberLinkCode, memberLinkCodeDigest, memberLinkDigest, normalizeMemberLinkEmail } from "@/lib/madhouse-member-link-recovery";
import { deliverNotification } from "@/lib/notification-provider";

export const runtime = "nodejs";
const json = (body: object, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
const genericMessage = "If we found one safe match, a one-time code was sent to the membership email you entered. If no code arrives, ask Madhouse reception to verify your account.";

export async function POST(request: Request) {
  if (request.headers.get("origin") !== new URL(request.url).origin) return json({ error: "This request could not be verified." }, 403);
  const raw = await request.text();
  if (raw.length > 4_000) return json({ error: "This request is too large." }, 413);
  let body: Record<string, unknown> | null = null;
  try { body = JSON.parse(raw) as Record<string, unknown>; } catch { return json({ error: "Check the membership email address." }, 400); }
  const originalEmail = normalizeMemberLinkEmail(body?.originalEmail);
  if (!originalEmail) return json({ error: "Enter the email address held by Madhouse." }, 400);
  const session = await serverSupabase();
  const { data: { user } } = await session.auth.getUser();
  if (!user) return json({ error: "Sign in to your R12 account before linking a membership." }, 401);
  if (!user.email_confirmed_at) return json({ error: "Verify your R12 sign-in email before linking a membership." }, 403);
  const secret = process.env.R12_MADHOUSE_JOIN_OTP_RATE_LIMIT_SECRET ?? "";
  if (Buffer.byteLength(secret, "utf8") < 32) return json({ error: "Secure account linking is temporarily unavailable. Ask Madhouse reception for help." }, 503);
  const ip = (request.headers.get("x-real-ip") ?? request.headers.get("x-forwarded-for")?.split(",")[0] ?? "unknown").trim().slice(0, 128);
  const code = createMemberLinkCode();
  const admin = adminSupabase();
  const { data, error } = await admin.rpc("club_begin_madhouse_member_link_recovery", {
    p_user_id: user.id,
    p_original_email: originalEmail,
    p_email_digest: memberLinkDigest(secret, "email", originalEmail),
    p_ip_digest: memberLinkDigest(secret, "ip", ip || "unknown"),
    p_code_digest: memberLinkCodeDigest(secret, user.id, originalEmail, code),
  });
  if (error) {
    console.error("[member-link-recovery] start RPC failed", { code: error.code ?? "unknown" });
    return json({ error: "Secure account linking is temporarily unavailable. Ask Madhouse reception for help." }, 503);
  }
  const result = data && typeof data === "object" ? data as Record<string, unknown> : {};
  if (result.should_send === true && typeof result.challenge_id === "string") {
    const delivery = await deliverNotification({
      id: `madhouse-link-${randomUUID()}`,
      recipientEmail: originalEmail,
      sender: "members",
      senderName: "Madhouse Gym",
      replyTo: { address: "contact@madhousegym.online", name: "Madhouse Gym" },
      subject: "Verify your Madhouse membership link",
      text: `Enter this one-time code in your signed-in R12 account to link your existing Madhouse membership: ${code}\n\nThe code expires in 10 minutes and can be used once. If you did not request this, ignore this email. Your membership and payment details will not change.\n\nMadhouse Gym`,
      html: `<div style="font-family:Arial,sans-serif;color:#211b28;max-width:560px;margin:auto"><p style="color:#7544a5;font-weight:bold">MADHOUSE GYM · R12</p><h1>Verify your membership link</h1><p>Enter this one-time code in the R12 account where you requested the link:</p><p style="font-size:32px;letter-spacing:8px;font-weight:bold">${code}</p><p>This code expires in 10 minutes and can be used once. If you did not request this, ignore this email. Your membership and payment details will not change.</p></div>`,
    });
    if (!delivery.ok) {
      await admin.rpc("club_fail_madhouse_member_link_recovery", { p_challenge_id: result.challenge_id });
    }
  }
  return json({ ok: true, message: genericMessage });
}
