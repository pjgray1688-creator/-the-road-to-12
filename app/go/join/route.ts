import { NextResponse } from "next/server";
import { MADHOUSE_JOINING_DESTINATION } from "@/lib/app-download-links";
import { madhousePublicJoiningEnabled, madhousePublicJoiningRequested } from "@/lib/madhouse-public-joining";

export function GET(request: Request) {
  if (madhousePublicJoiningRequested()) {
    if (!madhousePublicJoiningEnabled()) return new NextResponse("Madhouse online joining is not open yet.", { status: 503, headers: { "Cache-Control": "no-store" } });
    return NextResponse.redirect(new URL("/join/madhouse-gym", request.url), 302);
  }
  return NextResponse.redirect(MADHOUSE_JOINING_DESTINATION, 302);
}
