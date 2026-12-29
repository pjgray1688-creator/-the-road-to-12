import { NextRequest, NextResponse } from "next/server";
import { completePayPalPayIn3ReturnAction } from "@/app/club/join/paypal-actions";
export async function GET(request: NextRequest) {
  const providerOrderId = request.nextUrl.searchParams.get("token");
  const result = providerOrderId ? await completePayPalPayIn3ReturnAction(providerOrderId) : { ok: false };
  const target = new URL("/member-hub/shop?org=fa44592a-1593-4ad3-a621-63a4a4bcbceb&paypal=processing", request.url);
  if (!result.ok) target.searchParams.set("paypal", "pending");
  return NextResponse.redirect(target);
}
