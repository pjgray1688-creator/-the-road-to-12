import { NextResponse } from "next/server";
import { serverSupabase } from "@/lib/supabase-server";
import { madhousePublicJoiningOrganisationId, MADHOUSE_PRODUCTION_ORGANISATION_ID } from "@/lib/madhouse-public-joining";
import { decryptReadinessAnswers } from "@/lib/madhouse-health-screening";
import { createMadhouseHealthPdfs } from "@/lib/madhouse-health-pdf";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request, context: { params: Promise<{ kind: string }> }) {
  const { kind } = await context.params;
  if (!(["parq", "declaration", "terms"] as string[]).includes(kind)) return new NextResponse("Not found", { status: 404 });
  const url = new URL(request.url);
  const { data: { user } } = await (await serverSupabase()).auth.getUser();
  if (!user?.email_confirmed_at) return new NextResponse("Sign in required", { status: 401 });
  const orgId = url.searchParams.get("org");
  const allowedOrg = madhousePublicJoiningOrganisationId() ?? (process.env.VERCEL_ENV === "production" ? MADHOUSE_PRODUCTION_ORGANISATION_ID : null);
  if (!orgId || !allowedOrg || orgId !== allowedOrg) return new NextResponse("Not found", { status: 404 });
  try {
    const supabase = await serverSupabase();
    const { data, error } = await supabase.rpc("club_get_my_madhouse_health_documents", { p_organisation_id: orgId, p_action: "download" });
    if (error || !data || typeof data !== "object") return new NextResponse("Documents are unavailable", { status: 404 });
    const row = data as Record<string, unknown>;
    let answers;
    if (row.answers_stored === true) {
      if (typeof row.answers_ciphertext !== "string" || typeof row.answers_iv !== "string" || typeof row.answers_tag !== "string" || typeof row.screening_version !== "string") throw new Error("document_unavailable");
      answers = decryptReadinessAnswers({ userId: user.id, version: row.screening_version, ciphertext: row.answers_ciphertext, iv: row.answers_iv, tag: row.answers_tag });
    }
    const docs = await createMadhouseHealthPdfs({
      name: typeof user.user_metadata?.full_name === "string" ? user.user_metadata.full_name : typeof user.user_metadata?.first_name === "string" ? `${user.user_metadata.first_name} ${typeof user.user_metadata?.last_name === "string" ? user.user_metadata.last_name : ""}` : user.email ?? "Member",
      email: user.email ?? "", completedAt: String(row.completed_at), screeningTitle: String(row.screening_title), screeningVersion: String(row.screening_version),
      questions: Array.isArray(row.questions) ? row.questions as Array<{ key: string; text: string }> : [], answers, privateScreening: row.answers_stored !== true,
      declarationTitle: String(row.declaration_title), declarationVersion: String(row.declaration_version), declarationBody: String(row.declaration_body),
      termsVersion: String(row.terms_version ?? "Unavailable"), termsContent: String(row.terms_content ?? "Your accepted terms document is unavailable."), termsAcceptedAt: String(row.terms_accepted_at ?? row.completed_at),
    });
    const doc = kind === "parq" ? docs[0] : kind === "declaration" ? docs[1] : docs[2];
    return new NextResponse(new Uint8Array(doc.content), { headers: {
      "Content-Type": "application/pdf", "Content-Disposition": `attachment; filename="${doc.filename}"`,
      "Cache-Control": "private, no-store, max-age=0", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer",
    } });
  } catch {
    return new NextResponse("Documents are temporarily unavailable", { status: 503, headers: { "Cache-Control": "private, no-store" } });
  }
}
