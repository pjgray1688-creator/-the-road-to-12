import Link from "next/link";
import { redirect } from "next/navigation";
import { AppNav } from "@/components/app-nav";
import { ClubMemberActivationInvitations } from "@/components/club-member-activation-invitations";
import { AppShell, EmptyState, PageHeader, Surface } from "@/components/ui";
import { resolveClubOperationalContext } from "@/lib/club-server-context";
import { validInvitationSecret } from "@/lib/madhouse-member-invitation-token";
import { madhouseCustomerEmailAvailable } from "@/lib/notification-provider";
import { serverSupabase } from "@/lib/supabase-server";
import { madhouseServerOrganisationId } from "@/lib/madhouse-server-tenant";
import { madhouseInvitationDeliveryMode } from "@/lib/madhouse-acceptance";
import { ClubMemberLinkRecoveryReviews } from "@/components/club-member-link-recovery-reviews";

export default async function MadhouseMemberActivationPage({ searchParams }: { searchParams?: Promise<{ org?: string }> }) {
  const params = await searchParams;
  const tenantOrganisationId = madhouseServerOrganisationId();
  if (!tenantOrganisationId || (params?.org && params.org !== tenantOrganisationId)) {
    return <AppShell className="module-page club-page"><PageHeader eyebrow="R12 CLUB · MEMBERS" title="Member activation" /><Surface><EmptyState title="Management access required">Member activation is unavailable for this organisation in the current environment.</EmptyState><AppNav /></Surface></AppShell>;
  }
  const organisationId = tenantOrganisationId;
  const supabase = await serverSupabase();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect(`/account?app=club&mode=signIn&next=${encodeURIComponent(`/club/members/activation?org=${tenantOrganisationId}`)}`);
  const context = await resolveClubOperationalContext(supabase, user.id, organisationId);
  if (!context || context.organisation.id !== tenantOrganisationId || !["owner", "gym_admin"].includes(context.role)
    || !(await context.repository.hasCapability(context.organisation.id, user.id, "members.link_account"))) {
    return <AppShell className="module-page club-page"><PageHeader eyebrow="R12 CLUB · MEMBERS" title="Member activation" /><Surface><EmptyState title="Management access required">Only authorised Madhouse management can preview or send existing-member activation invitations.</EmptyState></Surface><AppNav /></AppShell>;
  }
  const { data: previewData, error: previewError } = await supabase.rpc("club_preview_madhouse_member_activation_invitations", { p_organisation_id: context.organisation.id });
  const { data: recoveryReviewData, error: recoveryReviewError } = await supabase.rpc("club_list_madhouse_member_link_recovery_reviews", { p_organisation_id: context.organisation.id });
  const recoveryReviews = !recoveryReviewError && Array.isArray(recoveryReviewData) ? recoveryReviewData as Array<{ id: string; account_email?: string; account_name?: string; original_email: string; customer_id?: string | null; requested_at: string }> : [];
  const preview = !previewError && previewData && typeof previewData === "object"
    ? previewData as { members?: Array<{ id: string; customer_id: string; display_name: string; masked_email: string; eligibility: string; state: string; sendable: boolean; invite_id?: string | null; invite_expires_at?: string | null }>; eligible_count?: number; counts?: Record<string, number> }
    : undefined;
  const invitationMode = madhouseInvitationDeliveryMode();
  // The database preview RPC evaluates the bounded window with database time
  // and suppresses non-allowlisted or expired synthetic recipients. The queue
  // RPC/trigger independently rechecks it, so render-time clocks are not used.
  const deliveryReady = invitationMode.enabled
    && validInvitationSecret(process.env.R12_MADHOUSE_MEMBER_INVITATION_TOKEN_SECRET)
    && Boolean(process.env.R12_NOTIFICATION_WORKER_SECRET?.trim() || process.env.CRON_SECRET?.trim())
    && madhouseCustomerEmailAvailable();
  return <AppShell className="module-page club-page">
    <PageHeader eyebrow="R12 CLUB · MEMBERS" title="Invite existing members to R12" description="Help current Madhouse members connect their existing membership to one verified R12 account." />
    <Surface>
      <p>Invitations are tied to one existing Madhouse customer and expire after seven days. Members must verify the exact invited email. Shared emails and identity conflicts require staff review.</p>
      {preview ? <ClubMemberActivationInvitations organisationId={context.organisation.id} preview={preview} deliveryReady={deliveryReady} /> : <EmptyState title="Preview unavailable">{safePreviewFailure(previewError?.code)} No email has been sent. Refresh the page after the reported database or permission issue is corrected.</EmptyState>}
      <section className="club-section"><h2>Member account-link reviews</h2><p className="muted">Members with a shared email or identity conflict are listed here. Verify identity using the existing account-link workflow before closing a request.</p>{recoveryReviewError ? <p role="alert">Account-link review requests could not be loaded.</p> : <ClubMemberLinkRecoveryReviews reviews={recoveryReviews} />}</section>
      <p><Link className="secondary" href={`/club/members?org=${encodeURIComponent(context.organisation.id)}`}>Back to Members</Link></p>
    </Surface>
    <AppNav />
  </AppShell>;
}

function safePreviewFailure(code?: string) {
  if (!code || !/^[0-9A-Z]{5,8}$/.test(code)) return "The preview service returned no diagnostic code.";
  const description: Record<string, string> = {
    "42501": "The database rejected the preview permission check.",
    "42883": "The required invitation preview function is missing from this database.",
    "42703": "The invitation preview function refers to a database column that is unavailable.",
    "57014": "The database cancelled the preview query because it exceeded its time limit.",
    "PGRST202": "The API schema cache cannot find the invitation preview function.",
  };
  return `${description[code] ?? "The invitation preview database request failed."} Diagnostic code: ${code}.`;
}
