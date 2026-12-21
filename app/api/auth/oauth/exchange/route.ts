import { NextRequest, NextResponse } from "next/server";
import { serverSupabase } from "@/lib/supabase-server";

function privateResponse(body: Record<string, unknown>, status = 200) {
  return NextResponse.json(body, {
    status,
    headers: { "Cache-Control": "private, no-store, max-age=0, must-revalidate", Vary: "Cookie, Origin" },
  });
}

/** Complete the OAuth PKCE exchange at the server cookie boundary before the app navigates. */
export async function POST(request: NextRequest) {
  const origin = request.headers.get("origin");
  if (origin !== request.nextUrl.origin || request.headers.get("sec-fetch-site") === "cross-site") {
    return privateResponse({ error: "same_origin_required" }, 403);
  }
  if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) {
    return privateResponse({ error: "invalid_request" }, 415);
  }

  let body: unknown;
  try { body = await request.json(); } catch { return privateResponse({ error: "invalid_request" }, 400); }
  if (!body || typeof body !== "object" || Array.isArray(body)) return privateResponse({ error: "invalid_request" }, 400);
  const input = body as Record<string, unknown>;
  const code = typeof input.code === "string" && input.code.length <= 2048 ? input.code : "";
  const flowId = typeof input.flowId === "string" && input.flowId.length <= 128 ? input.flowId : undefined;
  if (!code) return privateResponse({ error: "invalid_code" }, 400);

  try {
    const client = await serverSupabase();
    const { data, error } = await client.auth.exchangeCodeForSession(code, flowId ? { flowId } : undefined);
    if (error || !data.session?.user) return privateResponse({ error: "oauth_exchange_failed" }, 401);
    const { data: verified, error: verifyError } = await client.auth.getUser();
    if (verifyError || !verified.user || verified.user.id !== data.session.user.id || !verified.user.email_confirmed_at) {
      return privateResponse({ error: "oauth_identity_unverified" }, 401);
    }
    return privateResponse({ ok: true });
  } catch {
    return privateResponse({ error: "oauth_exchange_unavailable" }, 503);
  }
}
