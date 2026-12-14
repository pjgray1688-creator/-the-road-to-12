import Link from "next/link";
import { redirect } from "next/navigation";
import { AppNav } from "@/components/app-nav";
import { ClubSectionNav } from "@/components/club-shell";
import { AppShell, EmptyState, PageHeader, Surface } from "@/components/ui";
import { resolveMadhouseSystemAdministratorContext } from "@/lib/club-system-administration";
import { serverSupabase } from "@/lib/supabase-server";

export default async function MadhouseSystemAdministrationPage({ searchParams }: { searchParams?: Promise<{ org?: string }> }) {
  const client = await serverSupabase();
  const { data: { user } } = await client.auth.getUser();
  if (!user) redirect("/account?app=club&mode=signIn&next=%2Fclub%2Fmanagement%2Fsystem-administration");
  const context = await resolveMadhouseSystemAdministratorContext(client, user, (await searchParams)?.org);
  if (!context) return <AppShell className="module-page club-page"><PageHeader title="System Administration"/><EmptyState title="Access restricted">This area is limited to the named Madhouse system administrators.</EmptyState><AppNav/></AppShell>;
  const q = `?org=${encodeURIComponent(context.organisation.id)}`;
  const groups = [
    { title: "Membership and payments", items: [["Legacy membership migration", `/club/members/import${q}`], ["Historical provider reconciliation", `/club/launch-readiness/stripe${q}`]] },
    { title: "Email and integrations", items: [["Email preview and delivery tests", `/club/staff/email-preview${q}`], ["System configuration diagnostics", `/club/launch-readiness${q}`]] },
    { title: "Doors and supplier tools", items: [["Door and shared-station configuration", `/club/stations${q}`], ["Supplier catalogue and sweeper controls", `/club/shop/supplier-catalogue${q}`], ["Active Sports stock exception history", `/club/supplier-exceptions${q}`], ["Supplier import history", `/club/products/import-history${q}`]] },
  ];
  return <AppShell className="module-page club-page"><PageHeader title="System Administration" description="Restricted technical tools for the Madhouse platform."/><ClubSectionNav organisation={context.organisation} role={context.role} contexts={context.availableContexts} systemAdministrator/><section aria-label="Restricted administration tools">{groups.map(group=><Surface key={group.title}><div className="section-header"><div><span className="eyebrow">SYSTEM ADMINISTRATION</span><h2>{group.title}</h2></div></div><div className="club-profile-grid">{group.items.map(([title,href])=><Link className="club-detail-row" key={href} href={href}><strong>{title}</strong><span className="muted">Open restricted tools</span></Link>)}</div></Surface>)}</section><Link className="secondary" href={`/club/more${q}`}>Back to Management</Link><AppNav/></AppShell>;
}
