import { redirect } from "next/navigation";
import { AppNav } from "@/components/app-nav";
import { ClubSectionNav } from "@/components/club-shell";
import { AppShell, EmptyState, PageHeader, Surface } from "@/components/ui";
import { StripeMembershipReconciliationPanel } from "@/components/stripe-membership-reconciliation-panel";
import { resolveClubOrganisationContext } from "@/lib/club-server-context";
import { MADHOUSE_ORGANISATION_ID } from "@/lib/stripe-live-test";
import { serverSupabase } from "@/lib/supabase-server";

export const dynamic = "force-dynamic";

export default async function StripeMembershipReconciliationPage({ searchParams }: { searchParams?: Promise<{ org?: string }> }) {
  const client = await serverSupabase();
  const { data: { user } } = await client.auth.getUser();
  if (!user) redirect("/account?app=club&mode=signIn");
  const context = await resolveClubOrganisationContext(client, user.id, (await searchParams)?.org ?? MADHOUSE_ORGANISATION_ID);
  if (!context || context.organisation.id !== MADHOUSE_ORGANISATION_ID || !["owner", "gym_admin"].includes(context.role)) {
    return <AppShell className="module-page club-page"><PageHeader title="Stripe reconciliation"/><EmptyState title="Management access required">Stripe finance reconciliation is restricted to Madhouse owners and authorised managers.</EmptyState><AppNav/></AppShell>;
  }
  return <AppShell className="module-page club-page"><PageHeader eyebrow="R12 CLUB · FINANCE" title="Stripe reconciliation" description="Review billing references, imported financial history and customer identity evidence."/><ClubSectionNav organisation={context.organisation} role={context.role} contexts={context.availableContexts}/><Surface><StripeMembershipReconciliationPanel organisationId={context.organisation.id}/></Surface><AppNav/></AppShell>;
}
