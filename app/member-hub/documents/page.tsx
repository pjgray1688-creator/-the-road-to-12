import Link from "next/link";
import { redirect } from "next/navigation";
import { AppShell, PageHeader, Surface } from "@/components/ui";
import { serverSupabase } from "@/lib/supabase-server";
import { MADHOUSE_PRODUCTION_ORGANISATION_ID, madhousePublicJoiningOrganisationId } from "@/lib/madhouse-public-joining";
import { deriveMadhouseHealthPdfPassword } from "@/lib/madhouse-health-pdf";
import { healthDocumentPasswordReady } from "@/lib/madhouse-health-screening";
import { WithdrawHealthAnswersButton } from "@/components/withdraw-health-answers-button";

export default async function MadhouseDocumentsPage({ searchParams }: { searchParams: Promise<{ org?: string }> }) {
  const { org } = await searchParams;
  const supabase = await serverSupabase();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user?.email_confirmed_at) redirect("/account?mode=signIn&next=%2Fmember-hub%2Fdocuments");
  const expected = madhousePublicJoiningOrganisationId() ?? (process.env.VERCEL_ENV === "production" ? MADHOUSE_PRODUCTION_ORGANISATION_ID : null);
  if (!org || org !== expected) return <AppShell className="module-page"><PageHeader title="Membership documents"/><Surface>These documents are not available for this account.</Surface></AppShell>;
  const { data } = await supabase.rpc("club_get_my_madhouse_health_documents", { p_organisation_id: org, p_action: "view" });
  const record = data && typeof data === "object" ? data as Record<string, unknown> : null;
  const password = record && typeof record.record_id === "string" && healthDocumentPasswordReady()
    ? deriveMadhouseHealthPdfPassword(user.id, record.record_id) : null;
  return <AppShell className="module-page"><PageHeader eyebrow="MADHOUSE GYM" title="Your membership documents" description="Private downloads for your Madhouse member account."/>
    {!record ? <Surface><p>Your documents are not available. This can happen if your membership was linked from an existing gym record without a new joining screening.</p></Surface> : <>
      <Surface><h2>Download your documents</h2><p>These private links require your signed-in R12 account and are not public URLs.</p><ul>
        <li><a href={`/api/member-hub/documents/parq?org=${encodeURIComponent(org)}`}>Completed Exercise Readiness Questionnaire.pdf</a></li>
        <li><a href={`/api/member-hub/documents/declaration?org=${encodeURIComponent(org)}`}>Health and Safety Declaration.pdf</a></li>
        <li><a href={`/api/member-hub/documents/terms?org=${encodeURIComponent(org)}`}>Membership Terms and Conditions.pdf</a></li>
      </ul></Surface>
      {password ? <Surface><h2>Secure screening attachment password</h2><p>Your emailed screening PDF is encrypted. Use this password to open it. It is available only in your authenticated member account; it is never included in the email.</p><label>Password<input readOnly type="text" value={password} autoComplete="off" onFocus={event => event.currentTarget.select()} /></label></Surface> : null}
      {record.answers_stored === true ? <Surface><h2>Stored screening answers</h2><p>You can remove your saved answers at any time. The Health and Safety Declaration acceptance remains a separate record.</p><WithdrawHealthAnswersButton organisationId={org}/></Surface> : null}
      <Link href="/member-hub">Back to Member Area</Link>
    </>}
  </AppShell>;
}
