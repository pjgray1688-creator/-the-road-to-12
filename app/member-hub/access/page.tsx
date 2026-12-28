import Link from "next/link";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import type { ReactNode } from "react";
import { AppShell, EmptyState, PageHeader, Surface } from "@/components/ui";
import { MemberAccessPass, type MemberAccessPassData } from "@/components/member-access-pass";
import { MemberDemoNotice } from "@/components/member-demo-notice";
import { MemberAccessVenueEligibility } from "@/components/member-access-venue-eligibility";
import { AppNav } from "@/components/app-nav";
import { serverSupabase } from "@/lib/supabase-server";
import { hasPlayReviewerEntitlement } from "@/lib/play-reviewer";
import { madhousePublicJoiningEnabled } from "@/lib/madhouse-public-joining";
import { eligibleJoinablePasses, mayShowExpiredPassRecovery } from "@/lib/member-pass-recovery";

export const dynamic = "force-dynamic";
export const revalidate = 0;

type MembershipRow = { organisation?: { id?: string; name?: string; slug?: string } };
type JoinablePass = { id: string; name: string; durationDays: number; priceMinor: number; billing: string; promotionTitle?: string; promotionFirstPeriodMinor?: number; promotionStartsAt?: string; promotionEndsAt?: string; promotionAvailable?: boolean };

export default async function MemberGymAccessPage({ searchParams }: { searchParams?: Promise<{ org?: string }> }) {
  const supabase = await serverSupabase();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/account?mode=signIn&next=%2Fmember-hub%2Faccess");

  const params = await searchParams;
  if (hasPlayReviewerEntitlement(user)) return <AccessShell><MemberDemoNotice/><EmptyState title="Gym access is unavailable in review mode">Sign in with your member account to view a live access credential.</EmptyState></AccessShell>;

  const requestedOrg = params?.org;
  const membershipResult = await supabase.rpc("club_list_my_memberships");
  const { data: memberships, error: membershipError } = membershipResult;
  if (membershipError) return <AccessShell><EmptyState title="Access information is temporarily unavailable">Please try again. Your PIN and QR are not shown until R12 can confirm your account.</EmptyState></AccessShell>;

  const rows = Array.isArray(memberships) ? memberships as MembershipRow[] : [];
  const madhouse = rows.filter((row) => {
    const slug = row.organisation?.slug?.toLowerCase() ?? "";
    const name = row.organisation?.name?.toLowerCase() ?? "";
    return slug.includes("madhouse") || name.includes("madhouse");
  });
  const selected = requestedOrg ? madhouse.find((row) => row.organisation?.id === requestedOrg) : madhouse[0];
  const organisationId = selected?.organisation?.id;
  const organisationName = selected?.organisation?.name ?? "Madhouse Gym";
  if (!organisationId) return <AccessShell><EmptyState title="Madhouse membership not linked">Link your existing gym membership to this R12 account to view Gym Access.</EmptyState><Link className="member-hub-link" href="/member-hub/link"><strong>Link existing membership</strong></Link></AccessShell>;

  const passResult = await supabase.rpc("club_get_my_access_pass", { p_organisation_id: organisationId });
  const pass = !passResult.error && passResult.data && typeof passResult.data === "object"
    ? passResult.data as MemberAccessPassData
    : undefined;

  // The database checks the linked identity, former pass, open billing
  // obligations and unresolved payment reviews before these repurchase links
  // are made available. A denied/paused membership cannot reach this branch.
  const recoveryResult = pass?.accessAllowed === false && pass.reason === "membership_expired"
    ? await supabase.rpc("club_get_my_madhouse_pass_recovery_eligibility")
    : { data: false, error: null };
  const mayRepurchasePass = !recoveryResult.error && mayShowExpiredPassRecovery(pass, recoveryResult.data === true, madhousePublicJoiningEnabled());
  const joinableResult = mayRepurchasePass
    ? await supabase.rpc("club_list_joinable_memberships", { p_organisation_id: organisationId })
    : { data: [], error: null };
  const joinableProducts: JoinablePass[] = (Array.isArray(joinableResult.data) ? joinableResult.data : [])
    .map(value => value && typeof value === "object" ? value as Record<string, unknown> : {})
    .map(row => ({ id: String(row.id), name: String(row.name), durationDays: Number(row.duration_days ?? 0), priceMinor: Number(row.price_minor), billing: String(row.billing ?? "one-off"),
      ...(typeof row.promotion_title === "string" ? { promotionTitle: row.promotion_title } : {}),
      ...(Number.isSafeInteger(row.promotion_first_period_minor) ? { promotionFirstPeriodMinor: Number(row.promotion_first_period_minor) } : {}),
      ...(typeof row.promotion_starts_at === "string" ? { promotionStartsAt: row.promotion_starts_at } : {}),
      ...(typeof row.promotion_ends_at === "string" ? { promotionEndsAt: row.promotion_ends_at } : {}),
      ...(typeof row.promotion_available === "boolean" ? { promotionAvailable: row.promotion_available } : {}) }));
  const joinablePasses = eligibleJoinablePasses(joinableProducts);
  const currentOffers = joinableProducts.filter(item => item.durationDays !== 1 && item.durationDays !== 7
    && item.promotionAvailable === true && item.promotionFirstPeriodMinor != null);

  return <AccessShell>
    <PageHeader title="Gym Access" description={organisationName}/>
    {pass ? <MemberAccessPass pass={pass}/> : <Surface className="member-hub-section"><EmptyState title="Your access pass could not be loaded">Refresh to try again. R12 will not display an old or unverified PIN or QR.</EmptyState><Link className="member-hub-link" href={`/member-hub/access?org=${encodeURIComponent(organisationId)}`}><strong>Try again</strong></Link></Surface>}
    {mayRepurchasePass && !joinableResult.error && joinablePasses.length ? <Surface className="member-hub-section member-pass-recovery" aria-label="Renew gym access">
      <h2>Ready to visit again?</h2>
      <p>Your previous pass has expired. Choose a new pass or explore memberships.</p>
      <div className="member-pass-recovery-options">{joinablePasses.map(item => <Link key={item.id} className="member-hub-link" href={`/join/madhouse-gym?product=${encodeURIComponent(item.id)}`}>
        <strong>Buy another {item.durationDays === 1 ? "Day Pass" : "Week Pass"} · £{(item.priceMinor / 100).toFixed(2)}</strong>
        {item.promotionTitle && item.promotionFirstPeriodMinor != null ? <small>Current offer · {item.promotionTitle}: £{(item.promotionFirstPeriodMinor / 100).toFixed(2)} first period</small> : null}
      </Link>)}{currentOffers.map(item=><Link key={`offer-${item.id}`} className="member-hub-link member-pass-recovery-offer" href={`/join/madhouse-gym?product=${encodeURIComponent(item.id)}`}><strong>Current joining offer · {item.promotionTitle ?? item.name}</strong><small>{item.name}: £{(item.promotionFirstPeriodMinor!/100).toFixed(2)} first month, then £{(item.priceMinor/100).toFixed(2)}{item.billing === "recurring" ? " monthly" : ""}.</small></Link>)}<Link className="member-hub-link" href="/join/madhouse-gym"><strong>Fancy becoming a member? Explore memberships.</strong></Link></div>
    </Surface> : null}
    <Suspense fallback={<p role="status" className="muted">Checking venue eligibility…</p>}><MemberAccessVenueEligibility organisationId={organisationId}/></Suspense>
  </AccessShell>;
}

function AccessShell({ children }: { children: ReactNode }) {
  return <AppShell className="module-page member-hub-page member-area-page member-access-page" showMemberAreaReturn={false}>{children}<AppNav /></AppShell>;
}
