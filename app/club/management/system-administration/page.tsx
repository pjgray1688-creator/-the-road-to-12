import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { AppNav } from "@/components/app-nav";
import { ClubSectionNav } from "@/components/club-shell";
import { AppShell, PageHeader, Surface } from "@/components/ui";
import { resolveMadhouseSystemAdministratorContext } from "@/lib/club-system-administration";
import { serverSupabase } from "@/lib/supabase-server";

export default async function MadhouseSystemAdministrationPage({ searchParams }: { searchParams?: Promise<{ org?: string }> }) {
  const client = await serverSupabase();
  const { data: { user } } = await client.auth.getUser();
  if (!user) redirect("/account?app=club&mode=signIn&next=%2Fclub%2Fmanagement%2Fsystem-administration");
  const context = await resolveMadhouseSystemAdministratorContext(client, user, (await searchParams)?.org);
  if (!context) notFound();
  const q = `?org=${encodeURIComponent(context.organisation.id)}`;
  const groups = [
    { title: "Membership and payments", items: [["Legacy membership imports", `/club/members/import${q}`], ["Stripe provider diagnostics", `/club/launch-readiness/stripe${q}`], ["Controlled Stripe verification", `/club/launch-readiness/stripe/live-test${q}`]] },
    { title: "Email and integrations", items: [["Email templates and delivery tests", `/club/staff/email-preview${q}`], ["System configuration", `/club/launch-readiness${q}`]] },
    { title: "Access and supplier configuration", items: [["Door hardware configuration", `/club/management/system-administration/access${q}`], ["Shared station configuration", `/club/stations${q}`], ["Supplier catalogue imports", `/club/shop/supplier-catalogue${q}`], ["Supplier import history", `/club/products/import-history${q}`]] },
  ];
  return <AppShell className="module-page club-page club-system-administration"><PageHeader title="System Administration" description="Technical configuration and diagnostic tools for Madhouse."/><ClubSectionNav organisation={context.organisation} role={context.role} contexts={context.availableContexts} systemAdministrator/><section className="club-system-admin-grid" aria-label="System administration tools">{groups.map(group=><Surface className="club-system-admin-group" key={group.title}><h2>{group.title}</h2><div className="club-system-admin-links">{group.items.map(([title,href])=><Link key={href} href={href}><strong>{title}</strong><span>Manage settings and review current configuration.</span><b aria-hidden="true">→</b></Link>)}</div></Surface>)}</section><Link className="secondary" href={`/club/more${q}`}>Back to Management</Link><AppNav/></AppShell>;
}
