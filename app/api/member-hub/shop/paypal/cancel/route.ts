import { NextRequest, NextResponse } from "next/server";
export async function GET(request: NextRequest) {
  return NextResponse.redirect(new URL("/member-hub/shop?org=fa44592a-1593-4ad3-a621-63a4a4bcbceb&paypal=cancelled", request.url));
}
