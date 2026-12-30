import Link from "next/link";
import Image from "next/image";
import { AppShell, PageHeader, Surface } from "@/components/ui";
import type { ClubMemberOperationalRead } from "@/lib/club-operational";
import type { ClubBalanceAccount } from "@/lib/club-commerce";
import type { ClubClassSession } from "@/lib/club-operations";
import type { Organisation, OrganisationLocation } from "@/lib/club";
import { memberMembershipStateLabel } from "@/lib/club-operational";
import { membershipPresentation } from "@/lib/club-membership-presentation";
import { memberClassDisplayTitle } from "@/lib/member-class-presentation";
import { MemberDemoNotice } from "@/components/member-demo-notice";
import { LoadRecovery } from "@/components/load-recovery";
import type { LoadFailureKind } from "@/lib/club-load-state";
import emptyStyles from "./member-hub-unlinked.module.css";
import styles from "./member-hub-dashboard.module.css";
import { MemberLinkedNotice } from "@/components/member-linked-notice";
import { memberMembershipDisplayStatus, selectMemberMembership } from "@/lib/member-membership-selection";
import { MadhouseSeasonalGreeting } from "@/components/madhouse-seasonal-greeting";
import { MemberNotificationNavLink } from "@/components/member-notification-centre";
import { MemberPayNow } from "@/components/member-pay-now";
import { listActionableRecoveryObligations, type MemberRecoveryObligation } from "@/lib/member-recovery-obligations";

const money = (minor?: number, currency = "GBP") => typeof minor === "number" ? new Intl.NumberFormat("en-GB", { style: "currency", currency }).format(minor / 100) : "Balance unavailable";
const dayTime = (value: string) => new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }).format(new Date(value));
const shortDate = (value: string) => new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", dateStyle: "medium" }).format(new Date(value));
export type MemberHubData = { organisation: Organisation; profile: ClubMemberOperationalRead; balance?: ClubBalanceAccount; sessions: ClubClassSession[]; locations?: OrganisationLocation[]; lifetimeProductIds?: string[]; recoveryObligations?: MemberRecoveryObligation[]; recoveryLoadFailed?: boolean };

function Icon({ kind }: { kind: "access" | "shop" | "classes" }) {
  const common = { viewBox: "0 0 24 24", width: 24, height: 24, fill: "none", stroke: "currentColor", strokeWidth: 1.8, strokeLinecap: "round" as const, strokeLinejoin: "round" as const, "aria-hidden": true as const };
  if (kind === "access") return <svg {...common}><path d="M4 21V5.5A2.5 2.5 0 0 1 6.5 3h11A2.5 2.5 0 0 1 20 5.5V21M2.5 21h19M8 7h8M8 11h8M14.5 16h.01"/></svg>;
  if (kind === "shop") return <svg {...common}><path d="M5 8h14l1 13H4L5 8Z"/><path d="M9 8V6a3 3 0 0 1 6 0v2"/></svg>;
  return <svg {...common}><rect x="3.5" y="5" width="17" height="16" rx="2.5"/><path d="M7.5 3v4M16.5 3v4M4 9.5h16M8 13h.01M12 13h.01M16 13h.01"/></svg>;
}

export function MemberHub({ data, demoMode = false, loadIssue, membershipLinked = false, membershipLinkIssue = false }: { data: MemberHubData[]; demoMode?: boolean; loadIssue?: LoadFailureKind; membershipLinked?: boolean; membershipLinkIssue?: boolean }) {
  if (!data.length && loadIssue) return <AppShell className={`module-page member-hub-page member-area-page ${styles.page}`}><LoadRecovery app="Member Hub" kind={loadIssue} signInHref={loadIssue === "session" ? "/account?mode=signIn&next=%2Fmember-hub" : undefined}/></AppShell>;
  if (!data.length) return <AppShell className={`module-page member-hub-page member-area-page member-hub-unlinked ${styles.page}`}>
    <PageHeader title="Member Area" />
    {membershipLinkIssue ? <Surface><strong>Your R12 account is verified.</strong><p>We couldn’t confirm the Madhouse membership link. Use Link existing membership to retry, or contact Madhouse support for a review.</p></Surface> : null}
    <Surface className={emptyStyles.panel}><div className={emptyStyles.intro}><Image src="/r12-app-assets/icon-192.png" alt="" width={48} height={48} priority/><div><h2>Connect your gym membership</h2><p>Link an existing membership or explore gyms available to join.</p></div></div><div className={emptyStyles.actions}><Link className={emptyStyles.actionCard} href="/member-hub/link"><strong>Link existing membership</strong><span>Verify the email address held by your gym.</span></Link><Link className={emptyStyles.actionCard} href="/join"><strong>Join a gym</strong><span>See locations and membership options.</span></Link></div></Surface>
  </AppShell>;

  return <AppShell className={`module-page member-hub-page member-area-page ${styles.page}`}>
    {membershipLinked ? <MemberLinkedNotice/> : null}
    {membershipLinkIssue ? <Surface><strong>Your R12 account is verified.</strong><p>We couldn’t confirm the Madhouse membership link. The existing membership has not been changed. Contact Madhouse support if it is missing.</p></Surface> : null}
    {loadIssue ? <LoadRecovery app="Member Hub" kind={loadIssue} signInHref={loadIssue === "session" ? "/account?mode=signIn&next=%2Fmember-hub" : undefined}/> : null}
    {demoMode ? <MemberDemoNotice/> : null}
    {data.map(item => {
      const orgId = encodeURIComponent(item.organisation.id);
      const projectedMembershipId = item.profile.access?.state === "active" ? item.profile.access.membershipId : undefined;
      const membership = selectMemberMembership(item.profile.memberships, undefined, projectedMembershipId);
      const displayStatus = membership ? memberMembershipDisplayStatus(membership, undefined, membership.id === projectedMembershipId) : undefined;
      const lifetime = membership ? membershipPresentation(membership.productName, item.lifetimeProductIds?.includes(membership.productId) === true) : undefined;
      const venues = item.locations ?? [];
      const accessIds = item.profile.access?.permittedLocationIds;
      const eligibleVenues = accessIds === null || item.profile.access?.policy === "organisation" || item.profile.access?.policy === "future_locations"
        ? venues.filter(location => location.active).map(location => location.name)
        : (accessIds ?? []).map(id => venues.find(location => location.id === id)?.name).filter((name): name is string => Boolean(name));
      const upcoming = item.sessions.filter(session => session.status === "scheduled" && session.visibility !== "private" && Date.parse(session.startsAt) >= Date.now()).sort((a,b) => a.startsAt.localeCompare(b.startsAt)).slice(0,2);
      const induction = item.profile.induction;
      const membershipNeedsAttention = Boolean(displayStatus && displayStatus !== "active");
      const recoverable = listActionableRecoveryObligations(item.recoveryObligations);
      const inductionNeedsAttention = Boolean(induction?.state.required && induction.state.state !== "complete");
      const madhouse = item.organisation.slug.toLowerCase().includes("madhouse");
      const manageHref = `/member-hub/profile?org=${orgId}`;
      return <div className={styles.dashboard} key={item.organisation.id}>
        <header className={styles.brand}><Image src={madhouse ? "/club-branding/madhouse-club-icon-source.png" : "/r12-app-assets/icon-192.png"} alt="" width={42} height={42} priority/><div className={styles.brandIdentity}><h1>Member Area</h1><span>{item.organisation.name}</span></div><div className={styles.notification}><MemberNotificationNavLink href="/member-hub/notifications"/></div></header>
        {madhouse ? <Link className={styles.accessAction} href={`/member-hub/access?org=${orgId}`}><span className={styles.accessIcon}><Icon kind="access"/></span><span><strong>Gym Access</strong><small>View your access status and pass</small></span><b aria-hidden="true">›</b></Link> : null}
        <nav className={styles.primaryActions} aria-label="Member services">
          <Link href={`/member-hub/shop?org=${orgId}`}><Icon kind="shop"/><strong>Shop</strong></Link>
          <Link href={`/member-hub/classes?org=${orgId}`}><Icon kind="classes"/><strong>Classes</strong></Link>
        </nav>
        {madhouse ? <MadhouseSeasonalGreeting/> : null}
        {madhouse ? <Surface className={styles.balance}><div><h2>Madhouse Balance</h2><strong>{money(item.balance?.balanceMinor,item.balance?.currency)}</strong></div><Link href={`/member-hub/balance?org=${orgId}`} aria-label="Manage Madhouse Balance">Manage</Link></Surface> : null}
        <Surface className={styles.membership}>
          <div className={styles.sectionTitle}><h2>My Membership</h2><Link href={manageHref}>Manage membership</Link></div>
          {membership && lifetime ? <><strong className={styles.membershipName}>{lifetime.name}</strong><div className={styles.membershipFacts}><span>{demoMode ? "Demo · " : ""}{memberMembershipStateLabel(displayStatus ?? membership.status)}</span><span>{lifetime.validity ?? (membership.endsAt ? `Expires ${shortDate(membership.endsAt)}` : "No expiry recorded")}</span><span>{eligibleVenues.length ? eligibleVenues.join(" · ") : "Venues not confirmed"}</span></div></> : <p>No active membership is recorded. Manage your member record for details.</p>}
          {membershipNeedsAttention ? <p className={styles.warning}>Your membership needs attention. <Link href={manageHref}>Review membership</Link></p> : null}
          {inductionNeedsAttention ? <p className={styles.warning}>Your induction needs attention. <Link href={`/member-hub/access?org=${orgId}`}>Review access</Link></p> : null}
        </Surface>
        {madhouse && item.recoveryLoadFailed ? <Surface className={styles.recoveryWarning} aria-label="Membership payment status unavailable"><strong>Membership payment status is unavailable.</strong><p>Check your membership before trying another payment.</p><Link href={manageHref}>Review membership</Link></Surface> : null}
        {madhouse && recoverable.length ? <Surface className={styles.recoveryWarning} aria-label="Outstanding membership payment">
          {recoverable.map(row => <div className={styles.recoveryItem} key={String(row.id)}>
            <div><strong>{String(row.state) === "overdue" ? "Membership payment overdue" : "Membership payment needs attention"}</strong>
              <span>{money(Number(row.amount_minor), String(row.currency ?? "GBP"))} outstanding{typeof row.next_due_at === "string" ? ` · Due ${shortDate(row.next_due_at)}` : ""}</span>
            </div>
            <MemberPayNow organisationId={item.organisation.id} obligationId={String(row.id)} label="Pay now / Reactivate membership" />
          </div>)}
        </Surface> : null}
        <Surface className={styles.classes}><div className={styles.sectionTitle}><h2>Upcoming Classes</h2><Link href={`/member-hub/classes?org=${orgId}`}>View All</Link></div>{upcoming.length ? upcoming.map(session => <div className={styles.classRow} key={session.id}><strong>{memberClassDisplayTitle(session.title, /^women\s+only$/i.test(session.title ?? "") ? "Girls and Gains" : undefined)}</strong><span>{dayTime(session.startsAt)}{session.locationId ? ` · ${venues.find(location => location.id === session.locationId)?.name ?? "Venue"}` : ""}{session.instructorName ? ` · ${session.instructorName}` : ""}</span></div>) : <p className={styles.empty}>No upcoming classes.</p>}</Surface>
        {madhouse ? <Link className={styles.glow} href={`/member-hub/glow-zone?org=${orgId}`}><Image src="/r12-app-assets/glow-zone-brand.png" width={44} height={44} alt=""/><span><strong>Glow Zone</strong><small>Carlton</small></span><b aria-hidden="true">›</b></Link> : null}
        <nav className={styles.more} aria-label="More member actions"><Link href={`/member-hub/schedule?org=${orgId}`}><span>My Bookings</span><b aria-hidden="true">›</b></Link><Link href={`/member-hub/orders?org=${orgId}`}><span>Order History</span><b aria-hidden="true">›</b></Link><Link href={`/member-hub/attendance?org=${orgId}`}><span>Attendance Leaderboard</span><b aria-hidden="true">›</b></Link></nav>
      </div>;
    })}
  </AppShell>;
}
