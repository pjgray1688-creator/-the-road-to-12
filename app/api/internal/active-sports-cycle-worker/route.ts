import { NextRequest, NextResponse } from "next/server";
import { verifyInternalWorkerAuth } from "@/lib/internal-worker-auth";
import { adminSupabase } from "@/lib/supabase-admin";

export const runtime = "nodejs";
export async function GET(request: NextRequest) {
  const auth = verifyInternalWorkerAuth(request, [process.env.CRON_SECRET]);
  if (auth === "missing_configuration") return NextResponse.json({ error: "CRON_SECRET is not configured" }, { status: 503 });
  if (auth === "unauthorized") return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", weekday: "short", hour: "2-digit", hourCycle: "h23" }).formatToParts(new Date());
  if (parts.find(part=>part.type==="weekday")?.value!=="Tue" || parts.find(part=>part.type==="hour")?.value!=="12") return NextResponse.json({ skipped: true, reason: "outside Tuesday midday Europe/London" });
  const { data, error } = await adminSupabase().rpc("club_rollover_active_sports_cycle", { p_at: new Date().toISOString() });
  if (error) { console.error("[active-sports-cycle] rollover failed", { code: error.code }); return NextResponse.json({ error: "Cycle rollover failed" }, { status: 500 }); }
  return NextResponse.json({ ...((data && typeof data === "object") ? data : {}), supplier_fetch: "unconfigured; manual CSV import remains the stock source" });
}
