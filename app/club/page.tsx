/* eslint-disable react-hooks/error-boundaries, react-hooks/purity */
import Link from "next/link";
import Image from "next/image";
import { redirect } from "next/navigation";
import { ClubSectionNav } from "@/components/club-shell";
import styles from "@/components/club-operations.module.css";
import { AppShell, EmptyState, PageHeader, Surface } from "@/components/ui";
import { serverSupabase } from "@/lib/supabase-server";
import { listClubOrganisationContexts, isClubStaffRole, toClubNavContexts } from "@/lib/club-server-context";
import { resolveOrganisationTheme } from "@/lib/club";
import type { Metadata } from "next";
import { clubMetadata } from "@/lib/club-metadata";
import { hasPlayReviewerEntitlement } from "@/lib/play-reviewer";
import { ClubMemberHome, MemberClubUnavailable } from "@/components/club-member-home";
import { ClubMembersDirectory } from "@/components/club-members-directory";
import { ClubMemberOnboarding } from "@/components/club-member-onboarding";
import type { ClubClassBooking, ClubClassSession, ClubServiceTransaction } from "@/lib/club-operations";
import { resolveMadhouseSystemAdministratorContext } from "@/lib/club-system-administration";

const roleLabel = (role: string) => role.replace(/_/g, " ").replace(/\b\w/g, letter => letter.toUpperCase());

export async function generateMetadata({ searchParams }: { searchParams?: Promise<{ org?: string; location?: string }> }): Promise<Metadata> {
  try {
    const supabase = await serverSupabase(); const { data: { user } } = await supabase.auth.getUser();
    if (!user) return clubMetadata("Overview");
    if (hasPlayReviewerEntitlement(user)) return clubMetadata("Google Play review · demo");
    const contexts = await listClubOrganisationContexts(supabase, user.id); const params = await searchParams; const orgId = params?.org; const organisation = contexts.find(item => item.organisation.id === orgId)?.organisation ?? (contexts.length === 1 ? contexts[0].organisation : undefined);
    return clubMetadata("Overview", organisation?.name);
  } catch { return clubMetadata("Overview"); }
}

export default async function ClubPage({ searchParams }: { searchParams?: Promise<{ org?: string; location?: string }> }) {
  const supabase = await serverSupabase();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) { const params = await searchParams; const next = `/club${params?.org ? `?org=${encodeURIComponent(params.org)}` : ""}`; redirect(`/account?mode=signIn&next=${encodeURIComponent(next)}`); }
  if (hasPlayReviewerEntitlement(user)) redirect("/club/reviewer");
  try {
    const contexts = await listClubOrganisationContexts(supabase, user.id);
    const params = await searchParams; const orgId = params?.org;
    const context = orgId ? contexts.find(item => item.organisation.id === orgId) : contexts.length === 1 ? contexts[0] : undefined;
    if (!context) return <AppShell className="module-page club-page"><PageHeader title="Choose your organisation" description="Select the gym workspace you want to use." />{contexts.length ? <Surface><div className={styles.quickGrid}>{contexts.map(item => <Link key={item.organisation.id} href={`/club?org=${encodeURIComponent(item.organisation.id)}`}><strong>{item.organisation.name}</strong><small>{roleLabel(item.role)} · Open workspace</small></Link>)}</div></Surface> : <EmptyState title="Club access required">Your account is not linked to an active Club organisation.</EmptyState>}</AppShell>;
    const theme = resolveOrganisationTheme(context.organisation);
    const role = context.role;
    const navContexts = toClubNavContexts(contexts);
    const systemAdministrator = Boolean(await resolveMadhouseSystemAdministratorContext(supabase, user, context.organisation.id));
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
      } catch {
        return <MemberClubUnavailable />;
      }
    }
    const [members, locations, products, declarations, sessions, orders, customers, canAssign, canManageStaff] = await Promise.all([context.repository.listMemberSummaries(context.organisation.id), context.repository.listLocations(context.organisation.id), context.repository.listProducts(context.organisation.id, true), context.repository.listCashDeclarations(context.organisation.id), context.repository.listClassSessions(context.organisation.id), context.repository.listOrders(context.organisation.id), context.repository.listCustomers(context.organisation.id), context.repository.hasCapability(context.organisation.id, user.id, "memberships.assign"), context.repository.hasCapability(context.organisation.id, user.id, "staff.permissions_manage")]);
    const billingResult = await supabase.rpc("club_list_membership_billing_attention", { p_organisation_id: context.organisation.id });
    const billingAttention = !billingResult.error && Array.isArray(billingResult.data) ? billingResult.data.length : 0;
    const shelfResult = await supabase.rpc("club_list_collection_shelf_checks", { p_organisation_id: context.organisation.id });
    const shelfAttention = !shelfResult.error && Array.isArray(shelfResult.data) ? shelfResult.data.length : 0;
    const priceMatchRows = systemAdministrator ? await supabase.rpc("club_list_price_match_requests", { p_organisation_id: context.organisation.id, p_status: "pending" }) : { data: [] as unknown[], error: null };
    const priceMatchCount = !priceMatchRows.error && Array.isArray(priceMatchRows.data) ? priceMatchRows.data.length : 0;
    const stockActionRows = systemAdministrator ? await supabase.rpc("club_list_active_sports_stock_actions", { p_organisation_id: context.organisation.id, p_include_resolved: false }) : { data: [] as unknown[], error: null };
    const stockActionCount = !stockActionRows.error && Array.isArray(stockActionRows.data) ? stockActionRows.data.length : 0;
    const now = Date.now();
    const upcoming = sessions.filter(session => session.status === "scheduled" && new Date(session.startsAt).getTime() >= now).sort((a, b) => a.startsAt.localeCompare(b.startsAt)).slice(0, 4);
    const awaiting = declarations.filter(item => item.status === "declared").length;
    const disputes = declarations.filter(item => item.status === "discrepancy").length;
    const attention = [awaiting ? { label: `${awaiting} cash ${awaiting === 1 ? "declaration" : "declarations"} need verification`, detail: "Review the location cash box", href: `/club/payments?org=${encodeURIComponent(context.organisation.id)}&view=cash` } : null, disputes ? { label: `${disputes} cash ${disputes === 1 ? "dispute" : "disputes"} need review`, detail: "Resolve the recorded discrepancy", href: `/club/payments?org=${encodeURIComponent(context.organisation.id)}&view=cash` } : null, billingAttention ? { label: `${billingAttention} membership ${billingAttention === 1 ? "payment" : "payments"} need attention`, detail: "Review failed payments and recovery", href: `/club/payments?org=${encodeURIComponent(context.organisation.id)}` } : null, shelfAttention ? { label: `${shelfAttention} collection shelf ${shelfAttention === 1 ? "check" : "checks"} due`, detail: "Check parcels physically still present", href: `/club/shop/collections?org=${encodeURIComponent(context.organisation.id)}` } : null, priceMatchCount ? { label: `${priceMatchCount} price match ${priceMatchCount === 1 ? "request" : "requests"} need review`, detail: "Verify the product, competitor stock and proposed price", href: `/club/price-matches?org=${encodeURIComponent(context.organisation.id)}` } : null, stockActionCount ? { label: `${stockActionCount} Active Sports ${stockActionCount === 1 ? "order" : "orders"} affected by unavailable stock`, detail: "Review customer orders against the latest imported supplier availability", href: `/club/supplier-exceptions?org=${encodeURIComponent(context.organisation.id)}` } : null].filter(Boolean) as Array<{ label: string; detail: string; href: string }>;
    const isMadhouse = theme.organisationName.toLowerCase() === "madhouse gym";
    return <AppShell className="module-page club-page"><PageHeader title="Overview" description={`${theme.organisationName} operations at a glance.`} /><ClubSectionNav organisation={context.organisation} role={role} contexts={navContexts} locations={locations} locationId={params?.location} systemAdministrator={systemAdministrator} />{isMadhouse ? <div className={styles.brandBanner}><Image src="/club-branding/madhouse-club-wide.png" alt="R12 Club × Madhouse Gym" width={1200} height={240} priority sizes="(max-width: 760px) 100vw, 1180px" /></div> : null}<div className={styles.overview}><Surface className={attention.length ? styles.attention : ""}><span className="eyebrow">NEEDS ATTENTION</span>{attention.length ? <div className={styles.attentionList}>{attention.map(item => <Link className={styles.attentionItem} href={item.href} key={item.label}><span><strong>{item.label}</strong><small>{item.detail}</small></span><b aria-hidden="true">›</b></Link>)}</div> : <p className="muted" style={{ marginTop: 12 }}>Nothing needs attention right now.</p>}</Surface><Surface><span className="eyebrow">MEMBER SEARCH</span><h2>Find a member</h2><p className="muted">Search by name or email to open the existing member-management workflow.</p><ClubMembersDirectory members={members} customers={customers} organisationId={context.organisation.id} /></Surface><Surface><span className="eyebrow">QUICK ACCESS</span><div className={styles.quickGrid}><Link href={`/club/checks?org=${encodeURIComponent(context.organisation.id)}${params?.location ? `&location=${encodeURIComponent(params.location)}` : ""}`}><strong>Daily checks</strong><small>Complete venue and equipment checks</small></Link><Link href={`/club/shop?org=${encodeURIComponent(context.organisation.id)}&view=sell`}><strong>Shop sale</strong><small>Open the staff till</small></Link><Link href={`/club/classes?org=${encodeURIComponent(context.organisation.id)}`}><strong>Classes</strong><small>{upcoming.length ? `${upcoming.length} coming up` : "No upcoming classes"}</small></Link><Link href={`/club/membership-billing?org=${encodeURIComponent(context.organisation.id)}`}><strong>Membership payments</strong><small>Review billing and recovery</small></Link><Link href={`/club/induction?org=${encodeURIComponent(context.organisation.id)}`}><strong>Inductions</strong><small>Manage member inductions</small></Link><Link href={`/club/shop/collections?org=${encodeURIComponent(context.organisation.id)}`}><strong>Collections</strong><small>Check orders awaiting action</small></Link>{canManageStaff ? <Link href={`/club/staff?org=${encodeURIComponent(context.organisation.id)}`}><strong>Staff</strong><small>Manage staff access and Club roles</small></Link> : null}</div></Surface><Surface><span className="eyebrow">MEMBER MANAGEMENT</span><h2>Member management</h2><p className="muted">Add or update a member and assign a membership or pass.</p><ClubMemberOnboarding organisationId={context.organisation.id} organisationSlug={context.organisation.slug} customers={customers} products={products} role={role} canAssign={canAssign} /></Surface><Surface><span className="eyebrow">UP NEXT</span>{upcoming.length ? upcoming.map(session => <div className="club-detail-row" key={session.id}><span>{session.title ?? "Scheduled class"}</span><span className="muted">{new Date(session.startsAt).toLocaleString("en-GB", { weekday: "short", hour: "2-digit", minute: "2-digit" })}</span></div>) : <p className="muted" style={{ marginTop: 12 }}>No upcoming classes scheduled.</p>}</Surface></div></AppShell>;
  } catch { return <AppShell className="module-page club-page"><PageHeader title="Club" description="Operational workspace." /><EmptyState title="Club couldn’t be loaded.">Try again shortly.</EmptyState></AppShell>; }
}
