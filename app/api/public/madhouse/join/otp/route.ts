import { NextResponse } from "next/server";
import { createHmac, randomUUID } from "node:crypto";
import { adminSupabase } from "@/lib/supabase-admin";
import { deliverNotification } from "@/lib/notification-provider";
import { MADHOUSE_DAY_PASS_ACCEPTANCE_RECIPIENT, isMadhousePublicJoiningTestRecipient, madhousePublicJoiningAcceptanceOnly, madhousePublicJoiningEnabled, madhousePublicJoiningMode } from "@/lib/madhouse-public-joining";
import { authPasswordIssueMessage, validateAuthPassword } from "@/lib/auth-password-policy";

const json = (body: object, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
const validEmail = (value: string) => value.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);

export async function POST(request: Request) {
  if (!madhousePublicJoiningEnabled()) return json({ error: "Madhouse online joining is unavailable." }, 404);
  const origin = request.headers.get("origin");
  if (!origin || origin !== new URL(request.url).origin) return json({ error: "This request could not be verified." }, 403);
  const raw = await request.text();
  if (raw.length > 8_000) return json({ error: "The request is too large." }, 413);
  const body = (() => { try { return JSON.parse(raw) as Record<string, unknown>; } catch { return null; } })();
  const firstName = typeof body?.firstName === "string" ? body.firstName.trim() : "";
  const lastName = typeof body?.lastName === "string" ? body.lastName.trim() : "";
  const email = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
  const password = typeof body?.password === "string" ? body.password : "";
  const resend = body?.resend === true;
  const passwordIssue = resend ? null : validateAuthPassword(password);
  if (!validEmail(email) || (!resend && (!firstName || firstName.length > 80 || !lastName || lastName.length > 80 || passwordIssue))) {
    return json({ error: !validEmail(email) || !firstName || firstName.length > 80 || !lastName || lastName.length > 80 ? "Check your name and email address." : authPasswordIssueMessage(passwordIssue) }, 400);
  }
  if (madhousePublicJoiningMode() === "preview" && !isMadhousePublicJoiningTestRecipient(email)) return json({ error: "This isolated joining flow accepts authorised test recipients only." }, 403);
  if (madhousePublicJoiningAcceptanceOnly() && email !== MADHOUSE_DAY_PASS_ACCEPTANCE_RECIPIENT) return json({ error: "This controlled acceptance is restricted to the authorised test recipient." }, 403);
  if (process.env.R12_EMAIL_PROVIDER !== "smtp") return json({ error: "Madhouse email verification is unavailable until the approved email sender is configured." }, 503);
  try {
    const admin = adminSupabase();
    const throttleSecret = process.env.R12_MADHOUSE_JOIN_OTP_RATE_LIMIT_SECRET ?? "";
    const clientIp = request.headers.get("x-real-ip")?.trim() ?? "";
    if (Buffer.byteLength(throttleSecret, "utf8") < 32 || !clientIp || clientIp.length > 128) {
      return json({ error: "Madhouse email verification is temporarily unavailable." }, 503);
    }
    const digest = (scope: "email" | "ip", value: string) => createHmac("sha256", throttleSecret).update(`${scope}:${value}`).digest("hex");
    const { data: allowed, error: throttleError } = await admin.rpc("club_consume_madhouse_join_otp_rate_limit", {
      p_email_digest: digest("email", email), p_ip_digest: digest("ip", clientIp),
    });
    if (throttleError || typeof allowed !== "boolean") return json({ error: "Madhouse email verification is temporarily unavailable." }, 503);
    if (!allowed) return json({ error: "Too many verification code requests. Please wait before trying again." }, 429);
    const { data, error } = resend
      ? await admin.auth.admin.generateLink({ type: "magiclink", email })
      : await admin.auth.admin.generateLink({
        type: "signup", email, password,
        options: { data: { first_name: firstName, last_name: lastName, display_name: `${firstName} ${lastName}`, origin_app: "madhouse", auth_return_to: "/join/madhouse-gym" } },
      });
    if (error || !data.properties.email_otp || !/^\d{6}$/.test(data.properties.email_otp)) return json({ error: "We couldn’t create your six-digit verification code. Check whether this email already has an R12 account, then try signing in." }, 409);
    const otp = data.properties.email_otp;
    const delivery = await deliverNotification({
      id: `madhouse-join-verify-${data.user.id}-${randomUUID()}`,
      recipientEmail: email,
      sender: "apparel",
      senderName: "Madhouse Gym",
      replyTo: { address: "contact@madhousegym.online", name: "Madhouse Gym" },
      subject: "Your Madhouse verification code",
      text: `Hi ${firstName},\n\nEnter this one-time code in the Madhouse joining form to verify your email:\n\n${otp}\n\nThis code expires soon. If you did not start a Madhouse application, you can ignore this email.\n\nMadhouse Memberships`,
      html: `<div style="font-family:Arial,sans-serif;color:#211b28;max-width:560px;margin:auto"><p style="color:#7544a5;font-weight:bold">MADHOUSE MEMBERSHIPS</p><h1>Verify your email</h1><p>Hi ${escapeHtml(firstName)}, enter this one-time code in the joining form:</p><p style="font-size:32px;letter-spacing:8px;font-weight:bold">${otp}</p><p>This code expires soon. If you did not start a Madhouse application, ignore this email.</p></div>`,
    });
    if (!delivery.ok) return json({ error: "We couldn’t deliver your verification email. Your application has not continued; contact Madhouse and quote the email delivery issue." }, 503);
    return json({ ok: true, email, otpType: resend ? "magiclink" : "signup" });
  } catch {
    return json({ error: "We couldn’t start email verification. Please try again." }, 503);
  }
}

function escapeHtml(value: string) { return value.replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]!); }
