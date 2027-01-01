import Link from "next/link";
import { redirect } from "next/navigation";
import { AppShell, EmptyState, PageHeader, Surface } from "@/components/ui";
import { ClubMemberClaim } from "@/components/club-member-claim";
import { serverSupabase } from "@/lib/supabase-server";
import { hasPlayReviewerEntitlement } from "@/lib/play-reviewer";
import { MemberDemoNotice } from "@/components/member-demo-notice";
import { autoLinkVerifiedMadhouseMember } from "@/lib/madhouse-auto-link";
import { MadhouseMemberLinkRecovery } from "@/components/madhouse-member-link-recovery";

export default async function LinkMembershipPage() {
  const supabase = await serverSupabase(); const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/account?mode=signIn&next=%2Fmember-hub%2Flink");
  if (hasPlayReviewerEntitlement(user)) return <AppShell className="module-page member-area-page member-link-page"><PageHeader title="Membership linking" description="This account is limited to the Google Play review demonstration."/><MemberDemoNotice/><Surface><EmptyState title="Membership changes are disabled">The review account cannot link, change, or activate a real gym membership.</EmptyState><Link className="secondary" href="/member-hub">Back to Member Area</Link></Surface></AppShell>;
  const { data } = await supabase.rpc("club_list_joinable_organisations");
  const organisations = Array.isArray(data) ? data as Array<{ id: string; name: string; slug?: string }> : [];
  await autoLinkVerifiedMadhouseMember(supabase, undefined, user);
  const claims = await Promise.all(organisations.map(async organisation => ({ organisation, claim: (await supabase.rpc("club_preview_existing_member_claim", { p_organisation_id: organisation.id })).data as { state: string; customer_id?: string; display_name?: string; email?: string; memberships?: Array<{ id: string; name: string; status: string }> } | null })));
  return <AppShell className="module-page member-area-page member-link-page"><PageHeader title="I’m already a member" description="Connect your existing gym membership to your verified personal R12 account." />{claims.length ? claims.map(({ organisation, claim }) => <Surface className="member-link-card" key={organisation.id}><h2>{organisation.name}</h2><ClubMemberClaim organisationId={organisation.id} supportHref={organisation.slug === "madhouse-gym" ? "mailto:contact@madhousegym.online" : undefined} claim={claim ?? { state: "staff_help_required" }} />{organisation.slug === "madhouse-gym" && claim?.state !== "ready" && claim?.state !== "already_linked" ? <MadhouseMemberLinkRecovery /> : null}</Surface>) : <Surface className="member-link-card"><EmptyState title="No gym is available">Ask your gym for the current account activation link.</EmptyState></Surface>}<Surface className="member-link-help"><h2>Need help?</h2><p className="muted">Shared email addresses and conflicting links are reviewed by Madhouse staff. Linking keeps your original membership, payment history and contact email.</p><Link className="secondary" href="/account">Password and account help</Link></Surface></AppShell>;
}
