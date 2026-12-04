"use server";

import { createHash } from "node:crypto";
import { revalidatePath } from "next/cache";
import { serverSupabase } from "@/lib/supabase-server";
import { resolveClubOrganisationContext } from "@/lib/club-server-context";
import { parseRecurringScheduleCsv, previewRecurringScheduleImport } from "@/lib/recurring-schedule-import";
import { prepareClubManagerScheduleEvidence } from "@/lib/clubmanager-schedule-staging";

async function authorised(organisationId: string) {
  const client = await serverSupabase();
  const { data: { user } } = await client.auth.getUser();
  if (!user) return null;
  const context = await resolveClubOrganisationContext(client, user.id, organisationId);
  if (!context || !(await context.repository.hasCapability(organisationId, user.id, "memberships.manage"))) return null;
  return { client, user };
}

export async function previewRecurringScheduleAction(organisationId: string, csv: string) {
  try {
    if (csv.length > 5_000_000) return { ok: false as const, error: "Schedule export is too large to review." };
    if (!(await authorised(organisationId))) return { ok: false as const, error: "Membership management access required." };
    const preview = previewRecurringScheduleImport(organisationId, parseRecurringScheduleCsv(csv));
    return { ok: true as const, preview };
  } catch {
    return { ok: false as const, error: "Schedule export could not be parsed. Check its CSV formatting and required columns." };
  }
}

export async function stageRecurringScheduleAction(organisationId: string, sourceName: string, csv: string) {
  try {
    const access = await authorised(organisationId);
    if (!access) return { ok: false as const, error: "Membership management access required." };
    if (csv.length > 5_000_000) return { ok: false as const, error: "Schedule export is too large to stage." };
    const rows = parseRecurringScheduleCsv(csv);
    const preview = previewRecurringScheduleImport(organisationId, rows);
    if (preview.errors.length) return { ok: false as const, error: preview.errors.join(" ") };
    if (!preview.readyForManagerApproval) return { ok: false as const, error: "Resolve the blocking schedule validation errors before staging." };
    const payload = preview.rows.map(({ row, fingerprint, blockingIssues, issues }) => ({
      organisationId,
      sourceScheduleId: row.sourceScheduleId,
      fingerprint,
      schedule: row,
      validationIssues: blockingIssues,
      reviewExclusions: issues.filter(issue => !blockingIssues.includes(issue)),
    }));
    const sourceFingerprint = createHash("sha256").update(csv, "utf8").digest("hex");
    const { data, error } = await access.client.rpc("club_stage_membership_schedule_import", {
      p_organisation_id: organisationId,
      p_source_name: sourceName.slice(0, 200),
      p_source_fingerprint: sourceFingerprint,
      p_rows: payload,
    });
    if (error) return { ok: false as const, error: error.code === "23505" ? "A schedule ID is already present in an earlier import." : "Schedule could not be staged. No collection was activated." };
    revalidatePath("/club/membership-billing/handover");
    return { ok: true as const, result: data };
  } catch {
    return { ok: false as const, error: "Schedule could not be staged. No collection was activated." };
  }
}

export async function stageClubManagerRecurringEvidenceAction(organisationId: string, files: Array<{ name: string; contents: string }>) {
  try {
    if (process.env.R12_CLUB_MANAGER_MIGRATION_STAGING_ENABLED !== "true") return { ok: false as const, error: "Club Manager evidence staging is disabled until isolated database and source reconciliation checks are approved." };
    const access = await authorised(organisationId);
    if (!access) return { ok: false as const, error: "Membership management access required." };
    const prepared = prepareClubManagerScheduleEvidence(files, organisationId);
    const { data, error } = await access.client.rpc("club_stage_clubmanager_recurring_evidence", {
      p_organisation_id: organisationId,
      p_source_name: "Club Manager recurring instruction evidence",
      p_source_fingerprint: prepared.aggregateFingerprint,
      p_source_manifest: prepared.manifest,
      p_rows: prepared.rows,
    });
    if (error) return { ok: false as const, error: "Legacy recurrence evidence could not be staged. No billing arrangement or collection was activated." };
    revalidatePath("/club/membership-billing/handover"); revalidatePath("/club/members/import");
    return { ok: true as const, result: data, rows: prepared.rows.length };
  } catch {
    return { ok: false as const, error: "Legacy recurrence evidence failed strict validation and was not staged." };
  }
}

export async function approveRecurringScheduleAction(organisationId: string, importId: string, note: string) {
  const access = await authorised(organisationId);
  if (!access) return { ok: false as const, error: "Membership management access required." };
  if (!note.trim()) return { ok: false as const, error: "An approval reason is required." };
  const { data, error } = await access.client.rpc("club_approve_membership_schedule_import", {
    p_organisation_id: organisationId, p_import_id: importId, p_approval_note: note,
  });
  if (error) return { ok: false as const, error: error.code === "22023" ? "Resolve the schedule exceptions before approving this import." : "Schedule approval could not be recorded." };
  revalidatePath("/club/membership-billing/handover");
  return { ok: true as const, result: data };
}

export async function recordMembershipHandoverAction(input: {
  organisationId: string; owner: string; cutoffAt: string; importId: string; cutoffEvidence: string;
  finalCollectionReconciliationEvidence: string; pendingPaymentsReviewed: boolean; emergencySuspensionTested: boolean;
}) {
  const access = await authorised(input.organisationId);
  if (!access) return { ok: false as const, error: "Membership management access required." };
  const cutoffMs = Date.parse(input.cutoffAt);
  if (!input.owner.trim() || !Number.isFinite(cutoffMs) || cutoffMs > Date.now() || !input.cutoffEvidence.trim() || !input.pendingPaymentsReviewed || !input.emergencySuspensionTested || input.finalCollectionReconciliationEvidence.trim().length < 10) {
    return { ok: false as const, error: "Record an elapsed Club Manager cutoff, final reconciliation, pending-payment review and tested emergency suspension." };
  }
  const { data, error } = await access.client.rpc("club_record_membership_collection_handover_reconciled", {
    p_organisation_id: input.organisationId, p_current_scheduling_owner: input.owner,
    p_external_cutoff_at: new Date(cutoffMs).toISOString(), p_import_id: input.importId,
    p_cutoff_evidence: input.cutoffEvidence, p_final_collection_reconciliation_evidence: input.finalCollectionReconciliationEvidence,
    p_emergency_suspension_tested: input.emergencySuspensionTested,
  });
  if (error) return { ok: false as const, error: "Handover evidence is incomplete or the schedule has not been approved." };
  revalidatePath("/club/membership-billing/handover");
  return { ok: true as const, result: data };
}

export async function materializeRecurringScheduleRowAction(input: {
  organisationId: string; rowId: string; reason: string; authorityEvidence: string; stripeTransferConfirmed: boolean;
}) {
  const access = await authorised(input.organisationId);
  if (!access) return { ok: false as const, error: "Membership management access required." };
  if (input.reason.trim().length < 10 || input.authorityEvidence.trim().length < 10) return { ok: false as const, error: "Record the approval reason and verified payer authority evidence." };
  const { data, error } = await access.client.rpc("club_materialize_membership_schedule_row", {
    p_organisation_id: input.organisationId, p_import_row_id: input.rowId,
    p_approval_reason: input.reason.trim(), p_authority_evidence: input.authorityEvidence.trim(),
    p_stripe_transferable_authority_confirmed: input.stripeTransferConfirmed,
  });
  if (error) return { ok: false as const, error: error.code === "23505" ? "A billing arrangement already exists or this provider identity is already linked. No duplicate obligation was created." : "Schedule could not be materialized. No provider collection was submitted." };
  revalidatePath("/club/membership-billing/handover");
  return { ok: true as const, result: data };
}

export async function reverseRecurringScheduleMaterializationAction(input: { organisationId: string; rowId: string; reason: string }) {
  const access = await authorised(input.organisationId);
  if (!access) return { ok: false as const, error: "Membership management access required." };
  if (input.reason.trim().length < 10) return { ok: false as const, error: "A clear reversal reason is required." };
  const { data, error } = await access.client.rpc("club_reverse_membership_schedule_materialization", {
    p_organisation_id: input.organisationId, p_import_row_id: input.rowId, p_reason: input.reason.trim(),
  });
  if (error) return { ok: false as const, error: "This schedule could not be reversed automatically. Any submitted or in-flight provider activity needs reconciliation." };
  revalidatePath("/club/membership-billing/handover");
  return { ok: true as const, result: data };
}

export async function suspendMembershipCollectionsAction(organisationId: string, reason: string) {
  const access = await authorised(organisationId);
  if (!access) return { ok: false as const, error: "Membership management access required." };
  const { data, error } = await access.client.rpc("club_suspend_membership_collections", { p_organisation_id: organisationId, p_reason: reason });
  if (error) return { ok: false as const, error: "Emergency suspension could not be confirmed." };
  revalidatePath("/club/membership-billing/handover");
  return { ok: true as const, result: data };
}

export async function resumeMembershipCollectionsAction(organisationId: string, reconciliationEvidence: string) {
  const access = await authorised(organisationId);
  if (!access) return { ok: false as const, error: "Membership management access required." };
  if (reconciliationEvidence.trim().length < 10) return { ok: false as const, error: "Record the provider reconciliation evidence before resuming." };
  const { data, error } = await access.client.rpc("club_resume_membership_collections", {
    p_organisation_id: organisationId, p_reconciliation_evidence: reconciliationEvidence.trim(),
  });
  if (error) return { ok: false as const, error: "Provider activity is still unresolved or suspension resumption was not approved." };
  revalidatePath("/club/membership-billing/handover");
  return { ok: true as const, result: data };
}

export async function recordFirstMembershipCollectionVerificationAction(input: { organisationId: string; importId: string; providerPaymentReference: string; evidence: string }) {
  const access = await authorised(input.organisationId);
  if (!access) return { ok: false as const, error: "Membership management access required." };
  const { data, error } = await access.client.rpc("club_record_first_membership_collection_verification", {
    p_organisation_id: input.organisationId, p_import_id: input.importId,
    p_provider_payment_reference: input.providerPaymentReference, p_evidence: input.evidence,
  });
  if (error) return { ok: false as const, error: "First collection verification could not be recorded." };
  revalidatePath("/club/membership-billing/handover");
  return { ok: true as const, result: data };
}
