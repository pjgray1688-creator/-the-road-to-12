import { NextRequest, NextResponse } from "next/server";
import { adminSupabase } from "@/lib/supabase-admin";
import { verifyAkuvoxCloudRequest } from "@/lib/akuvox-cloud-verification";

export const runtime = "nodejs";
export const maxDuration = 4;

export async function GET(request: NextRequest, { params }: { params: Promise<{ deviceId: string }> }) {
  const { deviceId } = await params;
  const result = await verifyAkuvoxCloudRequest({ deviceId, url: request.nextUrl, authorization: request.headers.get("authorization") }, async args => {
    const { data, error } = await adminSupabase().rpc("club_device_access_decision", args);
    return { data: data as { allowed?: unknown; decision?: unknown; unlockPermitted?: unknown } | null, error };
  });
  return NextResponse.json(JSON.parse(result.body), { status: result.status, headers: result.headers });
}
