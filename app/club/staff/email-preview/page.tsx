import { redirect } from "next/navigation";
import Link from "next/link";
import { AppNav } from "@/components/app-nav";
import { ClubSectionNav } from "@/components/club-shell";
import { AppShell, BackButton, EmptyState, PageHeader, Surface } from "@/components/ui";
import { ClubEmailPreview } from "@/components/club-email-preview";
import { resolveClubOperationalContext } from "@/lib/club-server-context";
import { serverSupabase } from "@/lib/supabase-server";
import { CLUB_STAFF_EMAIL_PREVIEW_KEYS, renderClubStaffEmailPreview } from "@/lib/club-staff-email-preview";

export default async function ClubEmailPreviewPage({ searchParams }: { searchParams?: Promise<{ org?: string }> }) {
  const supabase = await serverSupabase();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/account?app=club&mode=signIn&next=%2Fclub%2Fstaff%2Femail-preview");
  const context = await resolveClubOperationalContext(supabase, user.id, (await searchParams)?.org);
  if (!context || !(await context.repository.hasCapability(context.organisation.id, user.id, "staff.permissions_manage"))) return <AppShell className="module-page club-page"><PageHeader title="Email preview"/><EmptyState title="Management access required">Only authorised staff managers may preview or send allowlisted test emails.</EmptyState><AppNav /></AppShell>;
  const previews = Object.fromEntries(CLUB_STAFF_EMAIL_PREVIEW_KEYS.map(key => {
    const rendered = renderClubStaffEmailPreview(key, context.organisation.name);
    return [key, {
      fromName: rendered.senderName,
      fromAddress: rendered.senderAddress,
      subject: rendered.subject,
      destinationType: rendered.destinationType,
      agreementDelivery: key === "madhouse_join_welcome" ? "Full accepted terms are included in the message from the immutable joining snapshot. This preview uses no contractual text; real delivery is blocked until the accepted snapshot is verified." : undefined,
      testPreview: true,
      text: rendered.text,
      html: rendered.html,
    }];
  })) as Record<"staff_owner" | "staff_coach" | "member_activation" | "madhouse_member_invitation" | "madhouse_join_welcome", { fromName: string; fromAddress: string; subject: string; destinationType: string; agreementDelivery?: string; testPreview: boolean; text: string; html: string }>;
  return <AppShell className="module-page club-page"><PageHeader eyebrow="R12 CLUB · STAFF" title="Email preview & test" description="Review staff and Madhouse member email templates using example data only."/><ClubSectionNav organisation={context.organisation} role={context.role} contexts={context.availableContexts}/><Surface><ClubEmailPreview organisationId={context.organisation.id} previews={previews}/></Surface><BackButton href={`/club/staff?org=${encodeURIComponent(context.organisation.id)}`}>Back to Staff</BackButton><Link href={`/club/members/import?org=${encodeURIComponent(context.organisation.id)}`} className="member-hub-link">Member import</Link><AppNav/></AppShell>;
}
