import { NextRequest, NextResponse } from "next/server";
import { verifyInternalWorkerAuth } from "@/lib/internal-worker-auth";
import { adminSupabase } from "@/lib/supabase-admin";

export const runtime = "nodejs";
const ORGANISATION_ID = "fa44592a-1593-4ad3-a621-63a4a4bcbceb";
export async function GET(request: NextRequest) {
  const auth = verifyInternalWorkerAuth(request, [process.env.CRON_SECRET]);
  if (auth === "missing_configuration") return NextResponse.json({ error: "CRON_SECRET is not configured" }, { status: 503 });
  if (auth === "unauthorized") return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", weekday: "short", hour: "2-digit", hourCycle: "h23" }).formatToParts(new Date());
  if (parts.find(part=>part.type==="weekday")?.value!=="Sat" || parts.find(part=>part.type==="hour")?.value!=="08") return NextResponse.json({ skipped: true, reason: "outside Saturday 08:00 Europe/London check" });
  const { data, error } = await adminSupabase().rpc("club_reconcile_active_sports_stock_exceptions", { p_organisation_id: ORGANISATION_ID });
  if (error) { console.error("[active-sports-stock] reconciliation failed", { code: error.code }); return NextResponse.json({ error: "Stock reconciliation failed" }, { status: 500 }); }
  return NextResponse.json({ ...((data && typeof data === "object") ? data : {}), supplier_fetch: "unconfigured; the comparison uses the latest manually imported supplier catalogue" });
}
