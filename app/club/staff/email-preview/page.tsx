import { redirect } from "next/navigation";
import { AppNav } from "@/components/app-nav";
import { ClubSectionNav } from "@/components/club-shell";
import { AppShell, BackButton, EmptyState, PageHeader, Surface } from "@/components/ui";
import { ClubEmailPreview } from "@/components/club-email-preview";
import { resolveClubOperationalContext } from "@/lib/club-server-context";
import { serverSupabase } from "@/lib/supabase-server";
import { resolveMadhouseSystemAdministratorContext } from "@/lib/club-system-administration";
import { CLUB_STAFF_EMAIL_PREVIEW_KEYS, renderClubStaffEmailPreview } from "@/lib/club-staff-email-preview";

export default async function ClubEmailPreviewPage({ searchParams }: { searchParams?: Promise<{ org?: string }> }) {
  const supabase = await serverSupabase();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/account?app=club&mode=signIn&next=%2Fclub%2Fstaff%2Femail-preview");
  const context = await resolveClubOperationalContext(supabase, user.id, (await searchParams)?.org);
  const systemAdmin = context?.organisation.slug === "madhouse-gym" ? await resolveMadhouseSystemAdministratorContext(supabase,user,context.organisation.id) : undefined;
  if (!context || (context.organisation.slug === "madhouse-gym" ? !systemAdmin : !(await context.repository.hasCapability(context.organisation.id, user.id, "staff.permissions_manage")))) return <AppShell className="module-page club-page"><PageHeader title={context?.organisation.slug === "madhouse-gym" ? "System Administration" : "Email preview"}/><EmptyState title="Access restricted">Only authorised system administrators may preview or send allowlisted test emails.</EmptyState><AppNav /></AppShell>;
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
  return <AppShell className="module-page club-page"><PageHeader eyebrow="R12 CLUB · SYSTEM ADMINISTRATION" title="Email preview & test" description="Preview templates and send only allowlisted test messages."/><ClubSectionNav organisation={context.organisation} role={context.role} contexts={context.availableContexts} systemAdministrator={Boolean(systemAdmin)}/><Surface><ClubEmailPreview organisationId={context.organisation.id} previews={previews}/></Surface><BackButton href={systemAdmin ? `/club/management/system-administration?org=${encodeURIComponent(context.organisation.id)}` : `/club/staff?org=${encodeURIComponent(context.organisation.id)}`}>{systemAdmin ? "Back to System Administration" : "Back to Staff"}</BackButton><AppNav/></AppShell>;
}
