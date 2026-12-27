import { NextRequest, NextResponse } from "next/server";
import { adminSupabase } from "@/lib/supabase-admin";
import { verifyInternalWorkerAuth } from "@/lib/internal-worker-auth";

export const runtime = "nodejs";
export const maxDuration = 30;

export async function GET(request: NextRequest) {
  const auth = verifyInternalWorkerAuth(request, [process.env.CRON_SECRET]);
  if (auth === "missing_configuration") return NextResponse.json({ error: "Grace evaluator authentication is not configured" }, { status: 503 });
  if (auth === "unauthorized") return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { data, error } = await adminSupabase().rpc("club_evaluate_madhouse_recurring_grace", { p_as_of: new Date().toISOString() });
  if (error) {
    const safe = { code: typeof error.code === "string" ? error.code.slice(0, 32) : "UNKNOWN", message: typeof error.message === "string" ? error.message.replace(/[A-Za-z0-9_-]{24,}/g, "[redacted]").slice(0, 180) : "Grace evaluation failed" };
    console.error("[madhouse-grace-evaluation] RPC failed", safe);
    return NextResponse.json({ error: "Grace evaluation failed" }, { status: 503 });
  }
  return NextResponse.json(data ?? { evaluated: false });
}
