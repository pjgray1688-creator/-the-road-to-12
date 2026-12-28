import { NextRequest, NextResponse } from "next/server";
import { serverSupabase } from "@/lib/supabase-server";

export const runtime = "nodejs";
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function GET() {
  const client = await serverSupabase();
  const { data: { user } } = await client.auth.getUser();
  if (!user) return NextResponse.json({ error: "Sign in required" }, { status: 401 });
  const { data, error } = await client.rpc("club_list_my_notification_centre", { p_limit: 60 });
  if (error) return NextResponse.json({ error: "Notifications are unavailable" }, { status: 503 });
  return NextResponse.json(data ?? { notifications: [], unreadCount: 0, preferences: [] }, { headers: { "Cache-Control": "private, no-store" } });
}

export async function POST(request: NextRequest) {
  if (request.headers.get("origin") !== request.nextUrl.origin || request.headers.get("sec-fetch-site") === "cross-site") {
    return NextResponse.json({ error: "This request could not be verified." }, { status: 403 });
  }
  const client = await serverSupabase();
  const { data: { user } } = await client.auth.getUser();
  if (!user) return NextResponse.json({ error: "Sign in required" }, { status: 401 });
  let body: Record<string, unknown>;
  try { const value: unknown = await request.json(); if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(); body = value as Record<string, unknown>; }
  catch { return NextResponse.json({ error: "Invalid request" }, { status: 400 }); }
  let error;
  if (body.action === "mark_all_read") ({ error } = await client.rpc("club_mark_all_my_notifications_read"));
  else if (body.action === "mark_read" && typeof body.notificationId === "string" && uuid.test(body.notificationId)) ({ error } = await client.rpc("club_mark_my_notification_read", { p_notification_id: body.notificationId }));
  else if (body.action === "preference" && typeof body.organisationId === "string" && uuid.test(body.organisationId)
      && ["orders", "billing", "classes", "coaching", "announcements"].includes(String(body.category)) && typeof body.emailEnabled === "boolean") {
    ({ error } = await client.rpc("club_save_my_notification_preference", { p_organisation_id: body.organisationId, p_category: body.category, p_email_enabled: body.emailEnabled }));
  } else return NextResponse.json({ error: "Invalid notification action" }, { status: 400 });
  if (error) return NextResponse.json({ error: "That notification setting could not be saved" }, { status: 403 });
  return NextResponse.json({ ok: true }, { headers: { "Cache-Control": "private, no-store" } });
}
