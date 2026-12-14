import { redirect } from "next/navigation";
import { AppNav } from "@/components/app-nav";
import { AppShell, BackButton, EmptyState, PageHeader } from "@/components/ui";
import { ClubSectionNav } from "@/components/club-shell";
import { ClubMemberImport } from "@/components/club-member-import";
import { ClubPaymentReconciliationPreview } from "@/components/club-payment-reconciliation-preview";
import { ClubMemberActivationReadiness } from "@/components/club-member-activation-readiness";
import { serverSupabase } from "@/lib/supabase-server";
import { resolveClubOrganisationContext } from "@/lib/club-server-context";
import { resolveMadhouseSystemAdministratorContext } from "@/lib/club-system-administration";

export default async function ClubMemberImportPage({ searchParams }: { searchParams?: Promise<{ org?: string }> }) {
  const supabase=await serverSupabase(); const {data:{user}}=await supabase.auth.getUser(); if(!user) redirect("/account?mode=signIn"); const context=await resolveClubOrganisationContext(supabase,user.id,(await searchParams)?.org);
  const systemAdmin = context ? await resolveMadhouseSystemAdministratorContext(supabase, user, context.organisation.id) : undefined;
  if(!context || !systemAdmin || !(await context.repository.hasCapability(context.organisation.id,user.id,"members.import"))) return <AppShell className="module-page club-page"><PageHeader title="System Administration" description="Legacy membership migration is restricted." /><EmptyState title="Access restricted">Only Peter Gray and Keenan Freer can use this technical tool.</EmptyState><AppNav/></AppShell>;
  const products = await context.repository.listProducts(context.organisation.id, true);
  const membershipProducts = products.filter(product => product.kind === "membership" && !product.archivedAt).map(product => ({ id: product.id, name: product.name, isLifetime: product.isLifetime === true }));
  const readinessResult = await supabase.rpc("club_get_member_activation_readiness", { p_organisation_id: context.organisation.id });
  const readiness = readinessResult.data && typeof readinessResult.data === "object" && Array.isArray((readinessResult.data as { people?: unknown }).people) ? (readinessResult.data as { people: Array<{ customerId: string; displayName: string; accountState: string; sharedMembershipReviewRequired: boolean; payerConfirmationRequired: boolean; payerRecordMissing: boolean }> }).people : [];
  return <AppShell className="module-page club-page"><PageHeader title="Member import" description="Upload, map, validate and explicitly approve a ClubManager export."/><ClubSectionNav organisation={context.organisation} role={context.role} contexts={context.availableContexts}/><ClubMemberImport organisationId={context.organisation.id} membershipProducts={membershipProducts}/><ClubMemberActivationReadiness people={readiness}/><ClubPaymentReconciliationPreview organisationId={context.organisation.id}/><BackButton href={`/club/members?org=${encodeURIComponent(context.organisation.id)}`}>Back to members</BackButton><AppNav/></AppShell>;
}
