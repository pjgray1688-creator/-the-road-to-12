import { redirect } from "next/navigation";
import { getServerUser } from "@/lib/supabase-server";
import { clubRepository } from "@/lib/club-repository";
import { MemberHub, type MemberHubData } from "@/components/member-hub";
import { hasPlayReviewerEntitlement } from "@/lib/play-reviewer";
import { reviewerMemberHubData } from "@/lib/play-reviewer-member-data";
import { autoLinkVerifiedMadhouseMember } from "@/lib/madhouse-auto-link";
import { classifyLoadFailure, safeLoadFailureFields, type LoadFailureKind } from "@/lib/club-load-state";
import { uniqueMembershipOrganisationRows } from "@/lib/member-hub-view";
import { applyCanonicalMembershipLifecycle } from "@/lib/club-member-directory";
import { mergeCanonicalMemberAccess } from "@/lib/member-membership-selection";
import { MemberLinkedNotice } from "@/components/member-linked-notice";
import { listActionableRecoveryObligations } from "@/lib/member-recovery-obligations";

export default async function MemberHubPage({ searchParams }: { searchParams?: Promise<{ membershipLinked?: string; membershipLinkIssue?: string }> }) {
  const params = await searchParams;
  const membershipLinked = params?.membershipLinked === "1";
  const membershipLinkIssue = params?.membershipLinkIssue === "1";
  const { client: supabase, user, error: authError } = await getServerUser();
  if (!user && authError) return <MemberHub data={[]} loadIssue={classifyLoadFailure(authError)}/>;
  if (!user) redirect("/account?mode=signIn&next=%2Fmember-hub");
  if (hasPlayReviewerEntitlement(user)) return <MemberHub data={reviewerMemberHubData()} demoMode />;
  await autoLinkVerifiedMadhouseMember(supabase, undefined, user);
  const { data, error } = await supabase.rpc("club_list_my_memberships");
  if (error) {
    const kind = classifyLoadFailure(error);
    console.error("[member-hub] memberships load failed", safeLoadFailureFields(error));
    return <MemberHub data={[]} loadIssue={kind} membershipLinkIssue={membershipLinkIssue}/>;
  }
  const memberships = uniqueMembershipOrganisationRows(Array.isArray(data) ? data as Array<Record<string, unknown>> : []);
  const repository = clubRepository(supabase);
  const results = await Promise.all(memberships.map(async (item): Promise<{ data?: MemberHubData; issue?: LoadFailureKind }> => {
    const org = (item.organisation && typeof item.organisation === "object" ? item.organisation : {}) as Record<string, unknown>;
    const organisation = { id: String(org.id), name: String(org.name), slug: String(org.slug), active: org.active !== false, branding: org.branding as never };
    try {
      const loadedProfile = await repository.getMemberOperationalProfile(organisation.id, user.id);
      const projectionResult = organisation.id === "fa44592a-1593-4ad3-a621-63a4a4bcbceb" && loadedProfile.customer?.id
        ? await supabase.rpc("club_get_my_madhouse_member_access_projection", { p_organisation_id: organisation.id, p_customer_id: loadedProfile.customer.id })
        : { data: null, error: null };
      const projection = projectionResult.data && typeof projectionResult.data === "object" ? projectionResult.data as Record<string, unknown> : {};
      const profile = !projectionResult.error && projection.customer_id === loadedProfile.customer?.id && typeof projection.access_allowed === "boolean"
        ? { ...loadedProfile, memberships: applyCanonicalMembershipLifecycle(loadedProfile.memberships, projection as { membership_id?: unknown; membership_lifecycle_status?: unknown }), access: mergeCanonicalMemberAccess(loadedProfile.access, { state: projection.access_allowed ? "active" as const : projection.state === "needs_attention" ? "needs_attention" as const : "unavailable" as const, ...(typeof projection.reason === "string" ? { reason: projection.reason } : {}), ...(typeof projection.membership_id === "string" ? { membershipId: projection.membership_id } : {}), ...(typeof projection.valid_until === "string" ? { validUntil: projection.valid_until } : {}) }) }
        : loadedProfile;
      const [balance, sessions, products, locations, recoveryResult] = await Promise.all([
        profile.customer ? repository.getBalanceAccountForCustomer(organisation.id, profile.customer.id) : undefined,
        repository.listClassSessions(organisation.id),
        repository.listProducts(organisation.id, true),
        repository.listLocations(organisation.id),
        organisation.slug === "madhouse-gym"
          ? supabase.rpc("club_list_my_madhouse_recovery_obligations", { p_organisation_id: organisation.id })
          : Promise.resolve({ data: [], error: null }),
      ]);
      const recoveryObligations = recoveryResult.error ? undefined : listActionableRecoveryObligations(recoveryResult.data);
      return { data: { organisation, profile, balance, sessions, locations, lifetimeProductIds: products.filter(product => product.isLifetime).map(product => product.id), recoveryObligations, recoveryLoadFailed: Boolean(recoveryResult.error) } };
    } catch (reason) {
      const failure = safeLoadFailureFields(reason);
      console.error("[member-hub] organisation workspace load failed", failure);
      return { issue: failure.kind };
    }
  }));
  const loaded = results.flatMap(result => result.data ? [result.data] : []);
  const loadIssue = results.find(result => result.issue)?.issue;
  return <MemberHub data={loaded} loadIssue={loadIssue} membershipLinked={membershipLinked} membershipLinkIssue={membershipLinkIssue}/>;
}
