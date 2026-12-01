import { redirect } from "next/navigation";
import { AppNav } from "@/components/app-nav";
import { ClubSectionNav } from "@/components/club-shell";
import { AppShell, EmptyState, PageHeader, Surface } from "@/components/ui";
import { GoCardlessReconciliationPanel } from "@/components/gocardless-reconciliation-panel";
import { resolveClubOrganisationContext } from "@/lib/club-server-context";
import { MADHOUSE_ORGANISATION_ID } from "@/lib/stripe-live-test";
import { serverSupabase } from "@/lib/supabase-server";

export const dynamic = "force-dynamic";

export default async function GoCardlessReconciliationPage({ searchParams }: { searchParams?: Promise<{ org?: string }> }) {
  const client = await serverSupabase();
  const { data: { user } } = await client.auth.getUser();
  if (!user) redirect("/account?app=club&mode=signIn");
  const context = await resolveClubOrganisationContext(client, user.id, (await searchParams)?.org ?? MADHOUSE_ORGANISATION_ID);
  if (!context || context.organisation.id !== MADHOUSE_ORGANISATION_ID || !["owner", "gym_admin"].includes(context.role)) {
    return <AppShell className="module-page club-page"><PageHeader title="GoCardless reconciliation"/><EmptyState title="Management access required">This read-only payment reconciliation is restricted to Madhouse owners and authorised managers.</EmptyState><AppNav/></AppShell>;
  }
  return <AppShell className="module-page club-page"><PageHeader eyebrow="R12 CLUB · READ ONLY" title="GoCardless account reconciliation" description="Compare Carlton and Rotherham provider records with existing R12 billing references."/><ClubSectionNav organisation={context.organisation} role={context.role} contexts={context.availableContexts}/><Surface><GoCardlessReconciliationPanel organisationId={context.organisation.id}/></Surface><AppNav/></AppShell>;
}
