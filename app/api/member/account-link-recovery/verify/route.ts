import { NextResponse } from "next/server";
import { adminSupabase } from "@/lib/supabase-admin";
import { serverSupabase } from "@/lib/supabase-server";
import { memberLinkCodeDigest, memberLinkDigest, normalizeMemberLinkEmail } from "@/lib/madhouse-member-link-recovery";

export const runtime = "nodejs";
const json = (body: object, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

export async function POST(request: Request) {
  if (request.headers.get("origin") !== new URL(request.url).origin) return json({ error: "This request could not be verified." }, 403);
  const raw = await request.text();
  if (raw.length > 4_000) return json({ error: "This request is too large." }, 413);
  let body: Record<string, unknown> | null = null;
  try { body = JSON.parse(raw) as Record<string, unknown>; } catch { return json({ error: "Check the code and email address." }, 400); }
  const email = normalizeMemberLinkEmail(body?.originalEmail);
  const code = typeof body?.code === "string" ? body.code.trim() : "";
  if (!email || !/^\d{8}$/.test(code)) return json({ error: "Enter the eight-digit code and the membership email address." }, 400);
  const session = await serverSupabase();
  const { data: { user } } = await session.auth.getUser();
  if (!user) return json({ error: "Sign in to your R12 account before linking a membership." }, 401);
  if (!user.email_confirmed_at) return json({ error: "Verify your R12 sign-in email before linking a membership." }, 403);
  const secret = process.env.R12_MADHOUSE_JOIN_OTP_RATE_LIMIT_SECRET ?? "";
  if (Buffer.byteLength(secret, "utf8") < 32) return json({ error: "Secure account linking is temporarily unavailable. Ask Madhouse reception for help." }, 503);
  const { data, error } = await adminSupabase().rpc("club_verify_madhouse_member_link_recovery", {
    p_user_id: user.id,
    p_email_digest: memberLinkDigest(secret, "email", email),
    p_code_digest: memberLinkCodeDigest(secret, user.id, email, code),
  });
  if (error) {
    console.error("[member-link-recovery] verify RPC failed", { code: error.code ?? "unknown" });
    return json({ error: "Your membership could not be linked right now. Ask Madhouse reception for help." }, 503);
  }
  const state = data && typeof data === "object" ? (data as Record<string, unknown>).state : undefined;
  if (state === "linked") return json({ ok: true, state: "linked" });
  if (state === "staff_review") return json({ ok: false, error: "Reception needs to check this account link. Your membership and access have not changed." }, 409);
  return json({ ok: false, error: "That code is incorrect or expired. Request a new code or ask Madhouse reception for help." }, 400);
}
