import { redirect } from "next/navigation";
import { AppNav } from "@/components/app-nav";
import { AppShell, BackButton, EmptyState, PageHeader, Surface } from "@/components/ui";
import { ClubSectionNav } from "@/components/club-shell";
import { resolveClubOrganisationContext } from "@/lib/club-server-context";
import { serverSupabase } from "@/lib/supabase-server";
import Link from "next/link";
import { resolveMadhouseSystemAdministratorContext } from "@/lib/club-system-administration";

export default async function ClubMorePage({ searchParams }: { searchParams?: Promise<{ org?: string }> }) {
  const client = await serverSupabase(); const { data: { user } } = await client.auth.getUser(); if (!user) redirect("/account?mode=signIn");
  const context = await resolveClubOrganisationContext(client, user.id, (await searchParams)?.org);
  const systemAdminContext = context ? await resolveMadhouseSystemAdministratorContext(client, user, context.organisation.id) : undefined;
  const admin = context && ["gym_admin", "owner"].includes(context.role);
  if (!context || (!admin && !systemAdminContext)) return <AppShell className="module-page club-page"><PageHeader title="Management" /><EmptyState title="Management access required">Choose an organisation where you can manage Club settings.</EmptyState><AppNav /></AppShell>;
  const q = `?org=${encodeURIComponent(context.organisation.id)}`;
  return <AppShell className="module-page club-page"><PageHeader title="Management" description={admin ? "Manage staff and gym settings." : "Technical settings for the Madhouse platform."} /><ClubSectionNav organisation={context.organisation} role={context.role} contexts={context.availableContexts} systemAdministrator={Boolean(systemAdminContext)} />{admin ? <Surface><div className="section-header"><div><span className="eyebrow">GYM MANAGEMENT</span><h2>People and locations</h2></div></div><div className="club-profile-grid"><Link className="club-detail-row" href={`/club/locations${q}`}><strong>Locations</strong><span className="muted">Manage venue and everyday operating details.</span></Link><Link className="club-detail-row" href={`/club/staff${q}`}><strong>Staff</strong><span className="muted">Manage staff access, invitations and roles.</span></Link></div></Surface> : null}{systemAdminContext ? <Surface><div className="section-header"><div><span className="eyebrow">RESTRICTED</span><h2>System Administration</h2></div></div><p className="muted">Technical configuration, migration and provider tools are available only to Peter Gray and Keenan Freer.</p><Link className="primary" href={`/club/management/system-administration${q}`}>Open System Administration</Link></Surface> : null}<BackButton href={`/club${q}`}>Back to home</BackButton><AppNav /></AppShell>;
}
