import { redirect } from "next/navigation";
import { AppNav } from "@/components/app-nav";
import { ClubSectionNav } from "@/components/club-shell";
import { ClubRecurringScheduleHandover } from "@/components/club-recurring-schedule-handover";
import { AppShell, EmptyState, PageHeader, Surface } from "@/components/ui";
import { resolveClubOrganisationContext } from "@/lib/club-server-context";
import { serverSupabase } from "@/lib/supabase-server";

export default async function MembershipCollectionHandoverPage({ searchParams }: { searchParams?: Promise<{ org?: string }> }) {
  const client = await serverSupabase();
  const { data: { user } } = await client.auth.getUser();
  if (!user) redirect("/account?app=club&mode=signIn");
  const context = await resolveClubOrganisationContext(client, user.id, (await searchParams)?.org);
  if (!context || !(await context.repository.hasCapability(context.organisation.id, user.id, "memberships.manage"))) {
    return <AppShell><PageHeader eyebrow="R12 CLUB · MEMBERSHIP BILLING" title="Collection handover" /><EmptyState title="Membership management access required">Only authorised Club managers can review recurring collection schedules and handover evidence.</EmptyState><AppNav /></AppShell>;
  }
  const [importsWithManifest, handoverResult, rowsResult, materializationsResult] = await Promise.all([
    client.from("club_membership_schedule_imports").select("id,status,source_name,source_row_count,source_fingerprint,staged_at,source_manifest")
      .eq("organisation_id", context.organisation.id).order("staged_at", { ascending: false }).limit(50),
    client.from("club_membership_collection_handovers").select("current_scheduling_owner,confirmed_external_cutoff_at,approved_by,approved_at,emergency_suspended_at,emergency_suspension_tested_at,approved_import_id,pending_provider_payments_reviewed_at,final_collection_reconciliation_evidence")
      .eq("organisation_id", context.organisation.id).maybeSingle(),
    client.from("club_membership_schedule_import_rows").select("id,import_id,schedule_data,validation_issues,review_exclusions")
      .eq("organisation_id", context.organisation.id).limit(10000),
    client.from("club_membership_schedule_materializations").select("import_row_id,materialized_at,reversed_at")
      .eq("organisation_id", context.organisation.id),
  ]);
  const importsResult = importsWithManifest.error?.code === "42703"
    ? await client.from("club_membership_schedule_imports").select("id,status,source_name,source_row_count,source_fingerprint,staged_at").eq("organisation_id", context.organisation.id).order("staged_at", { ascending: false }).limit(50)
    : importsWithManifest;
  const imports = !importsResult.error && Array.isArray(importsResult.data) ? importsResult.data : [];
  const handover = handoverResult.data;
  const materializations = !materializationsResult.error && Array.isArray(materializationsResult.data) ? materializationsResult.data : [];
  return <AppShell className="module-page club-page">
    <PageHeader eyebrow="R12 CLUB · MEMBERSHIP BILLING" title="Collection handover" description="Stage a verified schedule, review launch evidence and control emergency suspension." />
    <ClubSectionNav organisation={context.organisation} role={context.role} contexts={context.availableContexts} />
    <Surface>
      <h2>Current status</h2>
      <p className="muted">R12 recurring collections remain controlled by server-side feature flags. A staged import or recorded handover does not enable provider submissions.</p>
      {handoverResult.error ? <p className="muted">Handover status could not be confirmed.</p> : handover ? <p className="muted">Scheduling owner: {handover.current_scheduling_owner ?? "Unconfirmed"} · External cutoff: {handover.confirmed_external_cutoff_at ? new Date(handover.confirmed_external_cutoff_at).toLocaleString("en-GB") : "Unconfirmed"} · Emergency suspension: {handover.emergency_suspended_at ? "active" : "not active"}</p> : <p className="muted">No handover evidence is recorded. Club Manager remains the current scheduling owner.</p>}
      {importsResult.error || rowsResult.error ? <div role="status" className="club-finance-warning"><strong>Schedule staging is unavailable.</strong><p>{[importsResult.error, rowsResult.error].some(error => error?.code === "42P01") ? "The reviewed schedule staging tables are not present in this database yet. Ask an administrator to apply the schedule import staging update before uploading or reviewing exports." : "The secure schedule staging read could not be completed for this organisation. Ask an administrator to check the schedule import permissions and database update."} No collection state was changed.</p></div> : null}
      {handoverResult.error ? <div role="status" className="club-finance-warning"><strong>Handover evidence could not be read.</strong><p>The current owner, cutoff and review state cannot be confirmed. Handover evidence and collection review controls are hidden until this read is available. No collection state was changed.</p></div> : null}
      {materializationsResult.error?.code === "42P01" ? <p className="muted">Verified arrangement recording is not available in this database yet. This page will remain read-only for materialization until its separate reviewed update is installed.</p> : null}
    </Surface>
    {!importsResult.error && !rowsResult.error ? <Surface><ClubRecurringScheduleHandover organisationId={context.organisation.id} imports={imports} rows={Array.isArray(rowsResult.data) ? rowsResult.data : []} materializations={materializations} materializationAvailable={!materializationsResult.error} handoverAvailable={!handoverResult.error} emergencySuspended={Boolean(handover?.emergency_suspended_at)}
      handoverCutoffAt={handover?.confirmed_external_cutoff_at ?? null}
      handoverReadyImportId={handover?.confirmed_external_cutoff_at && handover.pending_provider_payments_reviewed_at && handover.final_collection_reconciliation_evidence && handover.emergency_suspension_tested_at
        && !handover.emergency_suspended_at ? handover.approved_import_id : null} /></Surface> : null}
    <AppNav />
  </AppShell>;
}
