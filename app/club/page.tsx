/* eslint-disable react-hooks/error-boundaries, react-hooks/purity */
import Link from "next/link";
import Image from "next/image";
import { redirect } from "next/navigation";
import { ClubSectionNav } from "@/components/club-shell";
import { resolveMadhouseSystemAdministratorContext } from "@/lib/club-system-administration";
import styles from "@/components/club-operations.module.css";
import { AppShell, EmptyState, PageHeader, Surface } from "@/components/ui";
import { getServerUser } from "@/lib/supabase-server";
import { listClubOrganisationContexts, isClubStaffRole, toClubNavContexts } from "@/lib/club-server-context";
import { resolveOrganisationTheme } from "@/lib/club";
import type { Metadata } from "next";
import { clubMetadata } from "@/lib/club-metadata";
import { hasPlayReviewerEntitlement } from "@/lib/play-reviewer";
import { ClubMemberHome } from "@/components/club-member-home";
import { LoadRecovery } from "@/components/load-recovery";
import { classifyLoadFailure, safeLoadFailureFields } from "@/lib/club-load-state";
import overviewStyles from "@/components/club-desktop-overview.module.css";
import type { ClubClassBooking, ClubClassSession, ClubServiceTransaction } from "@/lib/club-operations";
import { listLinkedInstructorIdentities, resolveInstructorName } from "@/lib/club-instructor-name";
import { displayClassTitle } from "@/lib/club-class-presentation";
import { MADHOUSE_PRODUCTION_ORGANISATION_ID } from "@/lib/madhouse-catalogue";
import { countDistinctMembershipSales } from "@/lib/madhouse-joining-safety";
import { isActionableApparelOrder, isActionableOrder } from "@/lib/club-order-operations";

const roleLabel = (role: string) => role.replace(/_/g, " ").replace(/\b\w/g, letter => letter.toUpperCase());

export async function generateMetadata({ searchParams }: { searchParams?: Promise<{ org?: string; location?: string }> }): Promise<Metadata> {
  try {
    const { client: supabase, user } = await getServerUser();
    if (!user) return clubMetadata("Overview");
    if (hasPlayReviewerEntitlement(user)) return clubMetadata("Google Play review · demo");
    const contexts = await listClubOrganisationContexts(supabase, user.id); const params = await searchParams; const orgId = params?.org; const organisation = contexts.find(item => item.organisation.id === orgId)?.organisation ?? (contexts.length === 1 ? contexts[0].organisation : undefined);
    return clubMetadata("Overview", organisation?.name);
  } catch { return clubMetadata("Overview"); }
}

export default async function ClubPage({ searchParams }: { searchParams?: Promise<{ org?: string; location?: string }> }) {
  const { client: supabase, user, error: authError } = await getServerUser();
  if (!user && authError && classifyLoadFailure(authError) !== "unavailable") {
    return <AppShell className="module-page club-page"><PageHeader eyebrow="R12 CLUB" title="Club"/><LoadRecovery app="Club" kind={classifyLoadFailure(authError)} signInHref="/account?app=club&mode=signIn&next=%2Fclub"/></AppShell>;
  }
  if (!user) { const params = await searchParams; const next = `/club${params?.org ? `?org=${encodeURIComponent(params.org)}` : ""}`; redirect(`/account?app=club&mode=signIn&next=${encodeURIComponent(next)}`); }
  if (hasPlayReviewerEntitlement(user)) redirect("/club/reviewer");
  try {
    const contexts = await listClubOrganisationContexts(supabase, user.id);
    const params = await searchParams; const orgId = params?.org;
    const context = orgId ? contexts.find(item => item.organisation.id === orgId) : contexts.length === 1 ? contexts[0] : undefined;
    if (!context) return <AppShell className="module-page club-page"><PageHeader eyebrow="R12 CLUB" title="Choose your organisation" description="Select the gym workspace you want to use." />{contexts.length ? <Surface><div className={styles.quickGrid}>{contexts.map(item => <Link key={item.organisation.id} href={`/club?org=${encodeURIComponent(item.organisation.id)}`}><strong>{item.organisation.name}</strong><small>{roleLabel(item.role)} · Open workspace</small></Link>)}</div></Surface> : <EmptyState title="Club access required">Your account is not linked to an active Club organisation.</EmptyState>}</AppShell>;
    const systemAdminContext = await resolveMadhouseSystemAdministratorContext(supabase, user, context.organisation.id);
    const systemAdministrator = Boolean(systemAdminContext);
    const theme = resolveOrganisationTheme(context.organisation);
    const role = context.role;
    const showMyAccess = context.organisation.id === MADHOUSE_PRODUCTION_ORGANISATION_ID;
    const navContexts = toClubNavContexts(contexts);
    if (!isClubStaffRole(role)) {
      try {
        const profile = await context.repository.getMemberOperationalProfile(context.organisation.id, user.id);
        const results = await Promise.allSettled([
          context.repository.getBalanceAccount(context.organisation.id, user.id),
          context.repository.listLocations(context.organisation.id),
          context.repository.listClassSessions(context.organisation.id),
          context.repository.listOrders(context.organisation.id),
          context.repository.listClassBookings(context.organisation.id),
          context.repository.listServiceTransactions(context.organisation.id),
          supabase.rpc("club_get_member_billing", { p_organisation_id: context.organisation.id, p_user_id: user.id }),
          context.repository.listProducts(context.organisation.id, true),
        ]);
        const value = <T,>(index: number, fallback: T): T => results[index]?.status === "fulfilled" ? results[index].value as T : fallback;
        const billingResult = value(6, { data: [] as unknown[] });
        const products = value(7, [] as Awaited<ReturnType<typeof context.repository.listProducts>>);
        const customerId = profile.customer?.id;
        const bookings = customerId ? value<ClubClassBooking[]>(4, []).filter(item => item.customerId === customerId) : [];
        const serviceTransactions = customerId ? value<ClubServiceTransaction[]>(5, []).filter(item => item.customerId === customerId) : [];
        const sessions = value<ClubClassSession[]>(2, []).filter(item => item.status === "scheduled" && new Date(item.startsAt).getTime() >= Date.now()).sort((a, b) => a.startsAt.localeCompare(b.startsAt));
        return <ClubMemberHome organisation={context.organisation} role={role} contexts={navContexts} profile={profile} balance={value(0, undefined)} locations={value(1, [])} sessions={sessions} orders={value(3, [])} bookings={bookings} serviceTransactions={serviceTransactions} billing={Array.isArray(billingResult.data) ? billingResult.data as Array<{ state?: string; amount_minor?: number; currency?: string; next_due_at?: string }> : []} lifetimeProductIds={products.filter(product => product.isLifetime).map(product => product.id)} />;
      } catch (error) {
        const failure = safeLoadFailureFields(error);
        console.error("[club] member workspace load failed", failure);
        return <AppShell className="module-page club-page"><PageHeader eyebrow="R12 CLUB" title="Club" description="Your Madhouse membership workspace."/><LoadRecovery app="Club member workspace" kind={failure.kind}/></AppShell>;
      }
    }
    const [locations, sessions, classTypes, memberIdentities] = await Promise.all([
      context.repository.listLocations(context.organisation.id),
      context.repository.listClassSessions(context.organisation.id),
      context.repository.listClassTypes(context.organisation.id),
      listLinkedInstructorIdentities(supabase, context.organisation.id),
    ]);
    const glowCarlton = locations.find(location => location.active && location.name.toLowerCase().includes("carlton"));
    const [glowCapability, glowLocationAccess] = await Promise.all([
      supabase.rpc("club_capability_allowed", { p_organisation_id: context.organisation.id, p_user_id: user.id, p_capability: "services.manage" }),
      glowCarlton ? supabase.rpc("club_location_authorized", { p_organisation_id: context.organisation.id, p_location_id: glowCarlton.id }) : Promise.resolve({ data: false, error: null }),
    ]);
    const canOpenGlowZone = Boolean(!glowCapability.error && glowCapability.data === true && glowCarlton && !glowLocationAccess.error && glowLocationAccess.data === true);
    const canViewApparelOrders=context.organisation.id===MADHOUSE_PRODUCTION_ORGANISATION_ID&&await context.hasCapability("commerce.pricing_manage");
    const [arrearsResult, ordersResult, salesResult, concessionResult] = await Promise.all([
      context.navigation.payments ? supabase.rpc("club_list_madhouse_membership_payment_attention", { p_organisation_id: context.organisation.id, p_location_id: params?.location ?? null }) : Promise.resolve({ data: null, error: null }),
      context.navigation.finance ? supabase.rpc("club_management_list_orders_secure", { p_organisation_id: context.organisation.id, p_search: null, p_status: null, p_location_id: params?.location ?? null, p_limit: 250 }) : Promise.resolve({ data: null, error: null }),
      context.navigation.members ? supabase.rpc("club_list_madhouse_recent_membership_sales", { p_organisation_id: context.organisation.id, p_location_id: params?.location ?? null, p_limit: 250 }) : Promise.resolve({ data: null, error: null }),
      context.navigation.members && context.organisation.id === MADHOUSE_PRODUCTION_ORGANISATION_ID
        ? supabase.rpc("club_list_madhouse_pending_concession_verifications", { p_organisation_id: context.organisation.id, p_location_id: params?.location ?? null, p_limit: 250 })
        : Promise.resolve({ data: null, error: null }),
    ]);
    const apparelOrdersResult=canViewApparelOrders?await supabase.rpc("club_list_madhouse_apparel_orders_secure",{p_organisation_id:context.organisation.id}):{data:null,error:null};
    const priceMatchRows = systemAdministrator && context.navigation.finance ? await supabase.rpc("club_list_price_match_requests", { p_organisation_id: context.organisation.id, p_status: "pending" }) : { data: null as unknown, error: null };
    const priceMatchError = Boolean(priceMatchRows.error);
    const priceMatchCount = Array.isArray(priceMatchRows.data) ? priceMatchRows.data.length : 0;
    const arrearsRows = Array.isArray(arrearsResult.data) ? arrearsResult.data as Array<Record<string, unknown>> : [];
    const orderRows = Array.isArray(ordersResult.data) ? ordersResult.data as Array<Record<string, unknown>> : [];
    const actionableOrders = orderRows.filter(isActionableOrder);
    const apparelOrders=Array.isArray(apparelOrdersResult.data)?apparelOrdersResult.data:[];
    const actionableApparelOrders=apparelOrders.filter(isActionableApparelOrder);
    const recentSales = Array.isArray(salesResult.data) ? salesResult.data as Array<Record<string, unknown>> : [];
    const recentMembershipSaleCount = countDistinctMembershipSales(recentSales);
    const operationalAlerts = [
      { label: "Payment & renewal attention", count: arrearsRows.length, unavailable: !context.navigation.payments || Boolean(arrearsResult.error), detail: "Arrears, grace, pending collections and missing imported renewal records", href: `/club/operational-alerts?org=${encodeURIComponent(context.organisation.id)}${params?.location ? `&location=${encodeURIComponent(params.location)}` : ""}&alert=arrears` },
      ...(context.organisation.id === MADHOUSE_PRODUCTION_ORGANISATION_ID ? [{ label: "Concession checks", count: Array.isArray(concessionResult.data) ? concessionResult.data.length : 0, unavailable: !context.navigation.members || Boolean(concessionResult.error) || !Array.isArray(concessionResult.data), detail: "New concession members awaiting an in-gym eligibility check", href: `/club/members/concession-eligibility?org=${encodeURIComponent(context.organisation.id)}${params?.location ? `&location=${encodeURIComponent(params.location)}` : ""}` }] : []),
      { label: "New members · last 7 days", count: recentMembershipSaleCount ?? 0, unavailable: !context.navigation.members || Boolean(salesResult.error) || recentMembershipSaleCount===undefined, detail: "People covered by confirmed new memberships, newest first", href: `/club/operational-alerts?org=${encodeURIComponent(context.organisation.id)}${params?.location ? `&location=${encodeURIComponent(params.location)}` : ""}&alert=new_memberships` },
      { label: "Outstanding orders", count: actionableOrders.length+actionableApparelOrders.length, unavailable: !context.navigation.finance || Boolean(ordersResult.error) || (context.organisation.id===MADHOUSE_PRODUCTION_ORGANISATION_ID&&(!canViewApparelOrders||Boolean(apparelOrdersResult.error))), detail: "Paid orders awaiting fulfilment, apparel dispatch and receipts needing review", href: `/club/orders?org=${encodeURIComponent(context.organisation.id)}${params?.location ? `&location=${encodeURIComponent(params.location)}` : ""}` },
      { label: "Sales price checks", count: priceMatchCount, unavailable: !systemAdministrator || !context.navigation.finance || priceMatchError, detail: "Pending requests requiring a pricing decision", href: `/club/price-matches?org=${encodeURIComponent(context.organisation.id)}${params?.location ? `&location=${encodeURIComponent(params.location)}` : ""}` },
    ];
    const now = Date.now();
    const upcomingSessions = sessions.filter(session => session.status === "scheduled" && new Date(session.startsAt).getTime() >= now).sort((a, b) => a.startsAt.localeCompare(b.startsAt));
    const upcoming = upcomingSessions.slice(0, 6);
    const nearestSessions = upcoming;
    return <AppShell className="module-page club-page">
      <PageHeader title="Overview" />
      <ClubSectionNav organisation={context.organisation} role={role} contexts={navContexts} locations={locations} locationId={params?.location} systemAdministrator={Boolean(systemAdminContext)} />
      {theme.organisationName.toLowerCase() === "madhouse gym" ? <div className={styles.brandBanner + " club-brand-banner"}><Image src="/club-branding/madhouse-club-wide.png" alt="R12 Club × Madhouse Gym" width={1200} height={240} priority sizes="(max-width: 760px) 100vw, 1180px" /></div> : null}
      <section className={overviewStyles.desktopOverview} aria-label="Club management overview">
        <Surface className="club-shift-actions"><div className={overviewStyles.panelHeading}><h3>Shift actions</h3></div><div className={overviewStyles.shiftActions}><Link className={overviewStyles.quickLink} href={`/club/work?org=${encodeURIComponent(context.organisation.id)}`}>My Shift <span aria-hidden="true">›</span></Link>{showMyAccess ? <Link className={overviewStyles.quickLink} href={`/club/my-access?org=${encodeURIComponent(context.organisation.id)}`}>My Access <span aria-hidden="true">›</span></Link> : null}{context.navigation.members ? <Link className={overviewStyles.quickLink} href={`/club/members?org=${encodeURIComponent(context.organisation.id)}`}>Members <span aria-hidden="true">›</span></Link> : null}<Link className={overviewStyles.quickLink} href={`/club/shop?org=${encodeURIComponent(context.organisation.id)}&view=sell`}>Till <span aria-hidden="true">›</span></Link><Link className={overviewStyles.quickLink} href={`/club/classes?org=${encodeURIComponent(context.organisation.id)}`}>Timetable <span aria-hidden="true">›</span></Link><Link className={overviewStyles.quickLink} href={`/club/checks?org=${encodeURIComponent(context.organisation.id)}${params?.location ? `&location=${encodeURIComponent(params.location)}` : ""}`}>Daily Checks <span aria-hidden="true">›</span></Link>{canOpenGlowZone ? <Link className={overviewStyles.quickLink} href={`/club/sunbeds?org=${encodeURIComponent(context.organisation.id)}`}>Glow Zone <span aria-hidden="true">›</span></Link> : null}</div></Surface>
        <div className={overviewStyles.mainGrid}>
          <div className={overviewStyles.column}><Surface><div className={overviewStyles.panelHeading}><h3>Operational alerts</h3></div><div className={overviewStyles.attentionList}>{operationalAlerts.map(item => <div className={overviewStyles.attentionItem} key={item.label}><span><strong>{item.label}</strong><small>{item.unavailable ? "Unavailable or restricted; count not loaded" : item.detail}</small></span><b>{item.unavailable ? "—" : item.count}</b><Link className={overviewStyles.attentionAction} href={item.href} aria-label={`Review ${item.label}`}>Review</Link></div>)}</div></Surface></div>
          <div className={overviewStyles.column}>
            <Surface><div className={overviewStyles.panelHeading}><h3>Upcoming Classes &amp; PT</h3><Link href={`/club/classes?org=${encodeURIComponent(context.organisation.id)}`}>Timetable</Link></div>{nearestSessions.length ? <div className={overviewStyles.sessionList}>{nearestSessions.map(session => { const venue = locations.find(location => location.id === session.locationId)?.name ?? "Venue not recorded"; const type = classTypes.find(item => item.id === session.classTypeId); const instructor = resolveInstructorName(session.hostUserId, session.instructorAssignmentId, memberIdentities, session.instructorName); const title = displayClassTitle(session.title, type?.name); return <div className={overviewStyles.session} key={session.id}><time dateTime={session.startsAt}>{new Date(session.startsAt).toLocaleString("en-GB", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</time><span><strong>{title}</strong><small>{venue} · {instructor}</small></span></div>; })}</div> : <p className={overviewStyles.emptyNote}>No upcoming sessions are scheduled.</p>}</Surface>
          </div>
        </div>
      </section>
    </AppShell>;
  } catch (error) {
    const failure = safeLoadFailureFields(error);
    console.error("[club] overview load failed", failure);
    return <AppShell className="module-page club-page"><PageHeader eyebrow="R12 CLUB" title="Club" description="Operational workspace."/><LoadRecovery app="Club" kind={failure.kind}/></AppShell>;
  }
}
