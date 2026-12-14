import Link from "next/link";
import Image from "next/image";
import { AppShell, EmptyState, PageHeader, Surface } from "@/components/ui";
import type { ClubMemberOperationalRead } from "@/lib/club-operational";
import type { ClubBalanceAccount, ClubOrder } from "@/lib/club-commerce";
import type { ClubClassSession } from "@/lib/club-operations";
import type { MemberScheduleItem } from "@/lib/club-scheduling";
import type { Organisation } from "@/lib/club";
import { memberMembershipStateLabel } from "@/lib/club-operational";
import { membershipPresentation } from "@/lib/club-membership-presentation";
import { memberClassDisplayTitle } from "@/lib/member-class-presentation";
import { MemberDemoNotice } from "@/components/member-demo-notice";
import { LoadRecovery } from "@/components/load-recovery";
import type { LoadFailureKind } from "@/lib/club-load-state";
import emptyStyles from "./member-hub-unlinked.module.css";

const money = (minor: number | undefined, currency = "GBP") => typeof minor === "number" ? new Intl.NumberFormat("en-GB", { style: "currency", currency }).format(minor / 100) : "—";
const date = (value: string) => new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", dateStyle: "medium", timeStyle: "short" }).format(new Date(value));
export type MemberHubData = { organisation: Organisation; profile: ClubMemberOperationalRead; balance?: ClubBalanceAccount; balanceHistory?: Array<{id:string;entryType:string;amountMinor:number;createdAt:string}>; sessions: ClubClassSession[]; bookings: Array<{ sessionId: string; status: string }>; orders: ClubOrder[]; schedule: MemberScheduleItem[]; lifetimeProductIds?: string[] };

export function MemberHub({ data, demoMode = false, loadIssue }: { data: MemberHubData[]; demoMode?: boolean; loadIssue?: LoadFailureKind }) {
  if (!data.length && loadIssue) return <AppShell className="module-page member-hub-page member-area-page"><PageHeader title="Member Area"/><LoadRecovery app="Member Hub" kind={loadIssue} signInHref={loadIssue === "session" ? "/account?mode=signIn&next=%2Fmember-hub" : undefined}/></AppShell>;
  if (!data.length) return <AppShell className="module-page member-hub-page member-area-page member-hub-unlinked">
    <PageHeader title="Member Area" description="Manage your gym membership and R12 member services in one place." />
    <Surface className={emptyStyles.panel}>
      <div className={emptyStyles.intro}>
        <Image src="/r12-app-assets/icon-192.png" alt="" width={56} height={56} priority />
        <div><h2>Connect your gym membership</h2><p>Link an existing membership or explore gyms that are available to join.</p></div>
      </div>
      <div className={emptyStyles.actions}>
        <Link className={emptyStyles.actionCard} href="/member-hub/link">
          <span className={emptyStyles.actionIcon} aria-hidden="true">↗</span>
          <strong>Link existing membership</strong>
          <span>Already a member? Verify the email address held by your gym.</span>
          <b aria-hidden="true">→</b>
        </Link>
        <Link className={emptyStyles.actionCard} href="/join">
          <span className={emptyStyles.actionIcon} aria-hidden="true">＋</span>
          <strong>Join a gym</strong>
          <span>See gym locations, joining availability and membership options.</span>
          <b aria-hidden="true">→</b>
        </Link>
      </div>
    </Surface>
  </AppShell>;
  return <AppShell className="module-page member-hub-page member-area-page"><PageHeader title="Member Area"/>{loadIssue ? <LoadRecovery app="Member Hub" kind={loadIssue} signInHref={loadIssue === "session" ? "/account?mode=signIn&next=%2Fmember-hub" : undefined}/> : null}{demoMode ? <MemberDemoNotice/> : null}{data.map(item => {
    const orderedMemberships = [...item.profile.memberships].sort((a,b)=>b.startsAt.localeCompare(a.startsAt));
    const currentMemberships = orderedMemberships.filter(m => m.status === "active" || m.status === "paused");
    const membershipsToShow = currentMemberships.length ? currentMemberships : orderedMemberships.slice(0,1);
    const upcoming = item.sessions.filter(session => session.status === "scheduled" && new Date(session.startsAt).getTime() >= Date.now()).slice(0, 3);
    const ownOrders = item.orders.filter(order => order.userId === item.profile.member.userId || (item.profile.customer?.id && order.customerId === item.profile.customer.id)).slice(0, 2);
    const orgId = encodeURIComponent(item.organisation.id);
    const inductionState = item.profile.induction?.state;
    return <div key={item.organisation.id} className="member-hub-tenant">
      <Surface className="member-hub-section member-tenant-identity">{item.organisation.slug?.toLowerCase().includes("madhouse") ? <Image className="member-tenant-logo" src="/club-branding/madhouse-club-wide.png" alt="Madhouse Gym" width={1200} height={240} sizes="(max-width: 760px) 100vw, 1180px"/> : <h2>{item.organisation.name}</h2>}</Surface>
      {item.organisation.slug === "madhouse-gym" ? <Surface className="member-hub-section"><span className="eyebrow">MEMBER PROFILE</span><h2>{item.profile.homeLocation?.active ? "Home gym" : "Choose your home gym"}</h2><p className="muted">{item.profile.homeLocation?.active ? `Current preference: ${item.profile.homeLocation.name}.` : "Set Rotherham or Carlton as your member shop default."} This does not affect access to either gym.</p><Link className="member-hub-link" href="/member-hub/profile"><strong>{item.profile.homeLocation?.active ? "Change home gym" : "Set preferred home gym"}</strong><small>Manage your saved preference</small></Link></Surface> : null}
      <Surface className="member-hub-section member-hub-shop-summary" aria-label="Member shop"><div className="section-heading-row"><div><span className="eyebrow">SHOP</span><h2>Shop</h2></div></div><Link className="member-hub-link member-shop-cta" href={`/member-hub/shop?org=${orgId}`}><strong>Open Member Shop</strong></Link><Link className="member-hub-link" href={`/member-hub/orders?org=${orgId}`}><strong>Order history</strong></Link></Surface>
      <Surface className="member-hub-section member-hub-balance"><div className="section-heading-row"><div><span className="eyebrow">MADHOUSE BALANCE{demoMode?" · DEMO":""}</span><h2>{money(item.balance?.balanceMinor, item.balance?.currency)}</h2></div><button className="secondary" type="button" disabled aria-describedby={`top-up-note-${orgId}`}>Top Up</button></div><p id={`top-up-note-${orgId}`} className="muted">Use your Balance for eligible purchases at your gym. Card top-up is not available yet.</p>{item.balanceHistory?.length?<div aria-label="Recent Balance activity">{item.balanceHistory.slice(0,3).map(entry=><div className="club-detail-row" key={entry.id}><span><strong>{balanceEntryLabel(entry.entryType)}</strong><small>{date(entry.createdAt)}</small></span><b>{entry.amountMinor>0?"+":""}{money(entry.amountMinor,item.balance?.currency)}</b></div>)}</div>:null}</Surface>
      <Surface className="member-hub-section">
        <span className="eyebrow">MEMBERSHIP &amp; ACCESS</span>
        {membershipsToShow.length ? membershipsToShow.map(membership => {
          const presentation = membershipPresentation(membership.productName, item.lifetimeProductIds?.includes(membership.productId) === true);
          return (
            <div className="club-detail-row" key={membership.id}>
              <span>
                <strong>{presentation.name}</strong>
                <small>{demoMode?"Demo membership":""}{demoMode?" · ":""}{memberMembershipStateLabel(membership.status)} · Starts {new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", dateStyle: "medium" }).format(new Date(membership.startsAt))}{presentation.validity ? ` · ${presentation.validity}` : membership.endsAt ? ` · Ends ${new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", dateStyle: "medium" }).format(new Date(membership.endsAt))}` : ""}{membership.holderUserIds.length > 1 ? " · Shared family membership" : ""}</small>
              </span>
              <strong>{memberMembershipStateLabel(membership.status)}{demoMode?" · demo":""}</strong>
            </div>
          );
        }) : <p className="muted">No active membership. Your linked gym record has not been assigned a membership yet.</p>}
        <div className="club-detail-row"><span>Gym access</span><strong>{item.profile.access?.state === "active" ? "Available" : "Check access status"}</strong></div>
        {item.profile.access?.state !== "active" && item.profile.access?.reason ? <p className="muted">{memberAccessReason(item.profile.access.reason)}</p> : null}
        {item.organisation.slug?.toLowerCase().includes("madhouse") ? <><Link className="member-hub-link" href={`/member-hub/access?org=${orgId}`}><strong>Open Gym Access</strong><small>View your current PIN and QR pass</small></Link><Link className="member-hub-link" href={`/member-hub/documents?org=${orgId}`}><strong>Membership documents</strong><small>Download your screening, declaration and accepted terms</small></Link></> : null}
        <div className="club-detail-row"><span>Induction</span><strong>{inductionState?.required ? inductionLabel(inductionState.state) : "Not required"}</strong></div>
        {inductionState?.required && inductionState.state !== "complete" ? <p className="muted">Complete or book the required induction before access can be fully confirmed.</p> : null}
      </Surface>
      <Surface className="member-hub-section member-hub-up-next"><div className="section-heading-row"><div><span className="eyebrow">UP NEXT</span><h2>Your schedule</h2></div></div>{item.schedule.slice(0,2).length ? item.schedule.slice(0,2).map(event=><div className="club-detail-row" key={`${event.eventType}-${event.id}`}><span><strong>{event.eventType === "class" ? memberClassDisplayTitle(event.title, /^women\s+only$/i.test(event.title) ? "Girls and Gains" : undefined) : event.title}</strong><small>{demoMode?"Sample · not reserved · ":""}{date(event.startsAt)}{event.staffName?` · with ${event.staffName}`:""}{event.locationName?` · ${event.locationName}`:""}</small></span><span className="muted">{demoMode?"Demo only":event.eventType==="pt_session"?"PT":"Class"}</span></div>) : <p className="muted">Nothing booked yet. Your appointments and booked classes will appear here.</p>}<Link className="member-hub-link" href={`/member-hub/schedule?org=${orgId}`}>View my schedule</Link></Surface>
      <Surface className="member-hub-section"><div className="section-heading-row"><div><span className="eyebrow">COMMUNITY</span><h2>Monthly attendance</h2></div></div><p className="muted">See this month’s visits across your Club locations.</p><Link className="member-hub-link" href={`/member-hub/attendance?org=${orgId}`}>View attendance leaderboard</Link></Surface>
      <Surface className="member-hub-section"><span className="eyebrow">CLASSES</span>{upcoming.length ? upcoming.map(session=><div className="club-detail-row" key={session.id}><span><strong>{memberClassDisplayTitle(session.title, /^women\s+only$/i.test(session.title ?? "") ? "Girls and Gains" : undefined)}</strong><small>{date(session.startsAt)}</small></span><span className="muted">{item.bookings.some(booking=>booking.sessionId===session.id&&booking.status!=="cancelled")?(demoMode?"Sample · not reserved":"Booked"):"Available"}</span></div>) : <p className="muted">No upcoming classes are available.</p>}<Link className="member-hub-link" href={`/member-hub/classes?org=${orgId}`}>View classes</Link></Surface>
      <Surface className="member-hub-section member-hub-orders-summary"><div className="section-heading-row"><span className="eyebrow">RECENT ORDERS</span>{ownOrders.length ? <span className="muted">Latest {ownOrders.length}</span> : null}</div>{ownOrders.length ? ownOrders.map(order=><div className="club-detail-row" key={order.id}><span>{order.items.map(line=>`${line.productName} ×${line.quantity}`).join(", ")}</span><strong>{money(order.totalMinor,order.currency)}</strong></div>) : <p className="muted">Your orders will appear here.</p>}</Surface>
      <div className="glow-zone-tile member-hub-section"><Link className="member-hub-link" href="/member-hub/glow-zone"><strong>GLOW ZONE @ CARLTON <span aria-hidden="true">→</span></strong></Link></div>
    </div>;
  })}</AppShell>;
}

function balanceEntryLabel(type:string){return ({top_up:"Balance added",refund:"Refund",purchase:"Purchase",manual_credit:"Balance adjustment",manual_debit:"Balance adjustment",promotional_credit:"Promotional credit",expiry:"Expired",adjustment:"Balance adjustment"} as Record<string,string>)[type]??"Balance activity";}
function inductionLabel(state:string){return ({complete:"Complete",due:"Due",overdue:"Overdue",booked:"Booked",incomplete:"Incomplete"} as Record<string,string>)[state]??"Status unavailable";}
function memberAccessReason(reason:string){return ({membership_paused:"Your membership is paused.",membership_inactive:"Your membership is not active.",membership_expired:"Your membership has expired.",payment_restriction:"Please check your membership payment status with your gym.",under_16:"Your age means additional access restrictions apply.",under_18:"24-hour access is not available to under-18s.",induction_incomplete:"Complete the required induction before access.",missing_date_of_birth:"Update your date of birth with your gym to confirm access eligibility."} as Record<string,string>)[reason]??"Please check your access status with your gym.";}
