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
import { liveAlerts } from "@/lib/club-live-alerts";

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
    const [locations, declarations, sessions, classTypes, memberIdentities] = await Promise.all([
      context.repository.listLocations(context.organisation.id),
      context.navigation.cashControls ? context.repository.listCashDeclarations(context.organisation.id) : Promise.resolve([]),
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
    const [shelfResult, operationsResult, orderRows, salesResult] = await Promise.all([
      supabase.rpc("club_list_collection_shelf_checks", { p_organisation_id: context.organisation.id }),
      context.navigation.members ? supabase.rpc("club_get_madhouse_operations_dashboard", { p_organisation_id: context.organisation.id }) : Promise.resolve({ data: null, error: null }),
      context.navigation.cashTill || context.navigation.finance ? context.repository.listOrders(context.organisation.id).catch(() => []) : Promise.resolve([]),
      context.navigation.members ? supabase.rpc("club_list_madhouse_recent_membership_sales", { p_organisation_id: context.organisation.id, p_limit: 8 }) : Promise.resolve({ data: [], error: null }),
    ]);
    const shelfAttention = !shelfResult.error && Array.isArray(shelfResult.data) ? shelfResult.data.length : 0;
    const priceMatchRows = systemAdministrator ? await supabase.rpc("club_list_price_match_requests", { p_organisation_id: context.organisation.id, p_status: "pending" }) : { data: [] as unknown[], error: null };
    const priceMatchError = Boolean(priceMatchRows.error);
    const priceMatchCount = Array.isArray(priceMatchRows.data) ? priceMatchRows.data.length : 0;
    const stockActionRows = systemAdministrator ? await supabase.rpc("club_list_active_sports_stock_actions", { p_organisation_id: context.organisation.id, p_include_resolved: false }) : { data: [] as unknown[], error: null };
    const stockActionCount = !stockActionRows.error && Array.isArray(stockActionRows.data) ? stockActionRows.data.length : 0;
    const operations = !operationsResult.error && operationsResult.data && typeof operationsResult.data === "object"
      ? liveAlerts(operationsResult.data as Record<string, unknown>)
      : {} as Record<string, unknown>;
    const operationRows = (key: string) => Array.isArray(operations[key]) ? operations[key] as Array<Record<string, unknown>> : [];
    const operationAttention: Array<{ label: string; detail: string; href: string; people?: Array<{ name: string; href: string }> }> = [];
    const memberHref = (row: Record<string, unknown>) => typeof row.customer_id === "string" ? `/club/members/customer/${encodeURIComponent(row.customer_id)}?org=${encodeURIComponent(context.organisation.id)}` : `/club/members?org=${encodeURIComponent(context.organisation.id)}`;
    const operationPeople = (rows: Array<Record<string, unknown>>) => [...new Map(rows.filter(row => typeof row.customer_id === "string").map(row => [String(row.customer_id), { name: typeof row.display_name === "string" ? row.display_name : "Member", href: memberHref(row) }])).values()].slice(0, 3);
    if (context.navigation.members && operationsResult.error) operationAttention.push({ label: "Member operations summary unavailable", detail: "Open the members directory", href: `/club/members?org=${encodeURIComponent(context.organisation.id)}` });
    for (const [key, label] of [
      ["in_grace", "Members in their seven-day payment grace period"],
      ["grace_expired", "Expired grace periods with payment still outstanding"],
      ["payment_review", "Payment exceptions needing review"],
      ["expired_cards", "Expired recurring cards"],
      ["expired_direct_debits", "Direct Debit mandates needing attention"],
    ] as const) {
      const rows = operationRows(key);
      if (rows.length) operationAttention.push({ label: `${rows.length} ${label.toLocaleLowerCase("en-GB")}`, detail: "Review affected member records", href: `/club/operational-alerts?org=${encodeURIComponent(context.organisation.id)}&alert=${key}`, people: operationPeople(rows) });
    }
    for (const [key, label] of [["new_customers", "New members registered in the last seven days"]] as const) {
      const rows = operationRows(key);
      if (rows.length) operationAttention.push({ label: `${rows.length} ${label.toLocaleLowerCase("en-GB")}`, detail: "Review the complete filtered list", href: `/club/operational-alerts?org=${encodeURIComponent(context.organisation.id)}&alert=${key}`, people: operationPeople(rows) });
    }
    const actionableOrders = orderRows.filter(order => ["pending_payment", "awaiting_cash_verification", "cash_disputed"].includes(String(order.status)));
    if (actionableOrders.length) operationAttention.push({ label: `${actionableOrders.length} orders need attention`, detail: "Review unpaid orders and cash payment exceptions", href: `/club/orders?org=${encodeURIComponent(context.organisation.id)}` });
    const recentSales = !salesResult.error && Array.isArray(salesResult.data) ? salesResult.data as Array<{ created_at?: string }> : [];
    if (recentSales.length) operationAttention.push({ label: `${recentSales.length} new membership sales in the last seven days`, detail: "Review recent paid membership starts", href: `/club/operational-alerts?org=${encodeURIComponent(context.organisation.id)}&alert=new_memberships` });
    if (systemAdministrator && priceMatchError) operationAttention.push({ label: "Price match requests could not be loaded", detail: "Retry the review queue and check your connection or access if it continues.", href: `/club/price-matches?org=${encodeURIComponent(context.organisation.id)}` });
    else if (systemAdministrator && priceMatchCount > 0) operationAttention.push({ label: `${priceMatchCount} pending price match ${priceMatchCount === 1 ? "request" : "requests"}`, detail: "Review customer requests and record a decision", href: `/club/price-matches?org=${encodeURIComponent(context.organisation.id)}` });
    const now = Date.now();
    const upcomingSessions = sessions.filter(session => session.status === "scheduled" && new Date(session.startsAt).getTime() >= now).sort((a, b) => a.startsAt.localeCompare(b.startsAt));
    const upcoming = upcomingSessions.slice(0, 6);
    const awaiting = declarations.filter(item => item.status === "declared").length;
    const disputes = declarations.filter(item => item.status === "discrepancy").length;
    const attention = [...operationAttention, context.navigation.cashControls && awaiting ? { label: `${awaiting} cash ${awaiting === 1 ? "declaration" : "declarations"} need verification`, detail: "Review the location cash box", href: `/club/shop?org=${encodeURIComponent(context.organisation.id)}&view=cash-review` } : null, context.navigation.cashControls && disputes ? { label: `${disputes} cash ${disputes === 1 ? "dispute" : "disputes"} need review`, detail: "Resolve the recorded discrepancy", href: `/club/shop?org=${encodeURIComponent(context.organisation.id)}&view=cash-review` } : null, shelfAttention ? { label: `${shelfAttention} collection shelf ${shelfAttention === 1 ? "check" : "checks"} due`, detail: "Check parcels physically still present", href: `/club/shop/collections?org=${encodeURIComponent(context.organisation.id)}` } : null, systemAdministrator && stockActionCount ? { label: `${stockActionCount} supplier stock ${stockActionCount === 1 ? "exception" : "exceptions"} need action`, detail: "Review affected Active Sports customer orders", href: `/club/supplier-exceptions?org=${encodeURIComponent(context.organisation.id)}` } : null].filter(Boolean) as Array<{ label: string; detail: string; href: string; people?: Array<{ name: string; href: string }> }>;
    const nearestSessions = upcoming;
    return <AppShell className="module-page club-page">
      <PageHeader title="Overview" />
      <ClubSectionNav organisation={context.organisation} role={role} contexts={navContexts} locations={locations} locationId={params?.location} systemAdministrator={Boolean(systemAdminContext)} />
      {theme.organisationName.toLowerCase() === "madhouse gym" ? <div className={styles.brandBanner + " club-brand-banner"}><Image src="/club-branding/madhouse-club-wide.png" alt="R12 Club × Madhouse Gym" width={1200} height={240} priority sizes="(max-width: 760px) 100vw, 1180px" /></div> : null}
      <section className={overviewStyles.desktopOverview} aria-label="Club management overview">
        <Surface className="club-shift-actions"><div className={overviewStyles.panelHeading}><h3>Shift actions</h3></div><div className={overviewStyles.shiftActions}><Link className={overviewStyles.quickLink} href={`/club/work?org=${encodeURIComponent(context.organisation.id)}`}>My Shift <span aria-hidden="true">›</span></Link>{showMyAccess ? <Link className={overviewStyles.quickLink} href={`/club/my-access?org=${encodeURIComponent(context.organisation.id)}`}>My Access <span aria-hidden="true">›</span></Link> : null}{context.navigation.members ? <Link className={overviewStyles.quickLink} href={`/club/members?org=${encodeURIComponent(context.organisation.id)}`}>Members <span aria-hidden="true">›</span></Link> : null}<Link className={overviewStyles.quickLink} href={`/club/shop?org=${encodeURIComponent(context.organisation.id)}&view=sell`}>Till <span aria-hidden="true">›</span></Link><Link className={overviewStyles.quickLink} href={`/club/classes?org=${encodeURIComponent(context.organisation.id)}`}>Timetable <span aria-hidden="true">›</span></Link><Link className={overviewStyles.quickLink} href={`/club/checks?org=${encodeURIComponent(context.organisation.id)}${params?.location ? `&location=${encodeURIComponent(params.location)}` : ""}`}>Daily Checks <span aria-hidden="true">›</span></Link>{canOpenGlowZone ? <Link className={overviewStyles.quickLink} href={`/club/sunbeds?org=${encodeURIComponent(context.organisation.id)}`}>Glow Zone <span aria-hidden="true">›</span></Link> : null}</div></Surface>
        <div className={overviewStyles.mainGrid}>
          <div className={overviewStyles.column}><Surface><div className={overviewStyles.panelHeading}><h3>Operational alerts</h3></div>{attention.length ? <div className={overviewStyles.attentionList}>{attention.map(item => <div className={overviewStyles.attentionItem} key={item.label}><span><strong>{item.label}</strong><small>{item.detail}</small>{"people" in item && item.people?.length ? <small>{item.people.map(person => <Link className="secondary" key={person.href} href={person.href}>{person.name}</Link>).reduce((prior, current) => <>{prior}{" · "}{current}</>, <></>)}</small> : null}</span><Link className="secondary" href={item.href} aria-label={`Manage ${item.label}`}>Open list</Link></div>)}</div> : <p className={overviewStyles.emptyNote}>Nothing needs attention right now.</p>}</Surface></div>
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
