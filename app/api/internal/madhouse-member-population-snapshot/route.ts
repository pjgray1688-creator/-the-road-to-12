import { NextRequest, NextResponse } from "next/server";
import { adminSupabase } from "@/lib/supabase-admin";
import { verifyInternalWorkerAuth } from "@/lib/internal-worker-auth";

export const runtime = "nodejs";
export const maxDuration = 30;

export async function GET(request: NextRequest) {
  const auth = verifyInternalWorkerAuth(request, [process.env.CRON_SECRET]);
  if (auth === "missing_configuration") return NextResponse.json({ error: "Snapshot authentication is not configured" }, { status: 503 });
  if (auth === "unauthorized") return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const now = new Date();
  const londonParts = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(now);
  const value = (type: string) => londonParts.find(part => part.type === type)?.value ?? "";
  const londonDate = `${value("year")}-${value("month")}-${value("day")}`;
  const utcDate = now.toISOString().slice(0, 10);
  // The 23:58 UTC run is useful during GMT, but is already the next London
  // day in BST. Skip it there; the 22:58 UTC run was 23:58 local.
  if (londonDate !== utcDate) return NextResponse.json({ skipped: "month-end snapshot already captured near London midnight" });
  const { data, error } = await adminSupabase().rpc("club_capture_madhouse_member_population_snapshot", { p_snapshot_date: londonDate });
  if (error) {
    console.error("[madhouse-member-population-snapshot] RPC failed", { code: error.code ?? "UNKNOWN", message: error.message?.slice(0, 180) });
    return NextResponse.json({ error: "Snapshot capture failed" }, { status: 503 });
  }
  return NextResponse.json(data ?? { captured: false });
}
