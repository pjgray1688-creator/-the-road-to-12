import Link from "next/link";
import { redirect } from "next/navigation";
import { AppNav } from "@/components/app-nav";
import { ClubSectionNav } from "@/components/club-shell";
import { AppShell, EmptyState, PageHeader, Surface } from "@/components/ui";
import { resolveClubOrganisationContext } from "@/lib/club-server-context";
import { resolveMadhouseSystemAdministratorContext } from "@/lib/club-system-administration";
import { serverSupabase } from "@/lib/supabase-server";

type Destination = { label: string; href: string };
const sectionLabels: Record<string, string> = {
  finance: "Finance & Payments",
  staff: "Staff & Rota",
  membership: "Membership Administration",
  shop: "Shop Administration",
  venues: "Venues & Settings",
};
const sectionDescriptions: Partial<Record<string, string>> = {
  staff: "Manage the team, assigned work and recurring operational routines.",
  membership: "Review member records and maintain the Club membership catalogue.",
  shop: "Manage customer orders, supplier products and the member facing shop.",
  venues: "Maintain locations, shared stations and venue services.",
};
export default async function ClubMorePage({ searchParams }: { searchParams?: Promise<{ org?: string; section?: string }> }) {
  const client = await serverSupabase(); const { data: { user } } = await client.auth.getUser();
  if (!user) redirect("/account?app=club&mode=signIn");
  const context = await resolveClubOrganisationContext(client, user.id, (await searchParams)?.org);
  const systemAdminContext = context ? await resolveMadhouseSystemAdministratorContext(client, user, context.organisation.id) : undefined;
  if (!context || (!context.navigation.management && !systemAdminContext)) return <AppShell className="module-page club-page"><PageHeader title="Management" description="Restricted Club administration and configuration." /><EmptyState title="Management access required">Your Club capabilities do not include a management area.</EmptyState><AppNav /></AppShell>;
  const q = `?org=${encodeURIComponent(context.organisation.id)}`;
  const [canImport, canClassSetup, canManagePricing, canManageOrders] = await Promise.all([
    context.repository.hasCapability(context.organisation.id, user.id, "members.import"),
    Promise.resolve(["gym_admin", "owner"].includes(context.role)),
    context.repository.hasCapability(context.organisation.id,user.id,"commerce.pricing_manage"),
    context.repository.hasCapability(context.organisation.id,user.id,"finance.manage"),
  ]);
  const glowLocations = context.organisation.slug === "madhouse-gym" && context.navigation.services
    ? await context.repository.listLocations(context.organisation.id).catch(() => [])
    : [];
  const carlton = glowLocations.find(location => location.active && location.name.toLocaleLowerCase("en-GB").includes("carlton"));
  const glowAccess = carlton
    ? await client.rpc("club_location_authorized", { p_organisation_id: context.organisation.id, p_location_id: carlton.id })
    : { data: false, error: null };
  const canManageGlowZone = context.navigation.services && context.navigation.management && context.navigation.finance && !glowAccess.error && glowAccess.data === true;
  const groups: Array<{ title: string; key: string; items: Destination[] }> = [
    { title: sectionLabels.finance, key: "finance", items: [
      ...(context.navigation.finance ? [{ label: "Finance & Sales", href: `/club/payments${q}` }, { label: "Membership Billing", href: `/club/membership-billing${q}` }, ...(context.organisation.slug === "madhouse-gym" ? [...(context.navigation.memberships ? [{ label: "Recurring collection handover", href: `/club/membership-billing/handover${q}` }] : []), { label: "GoCardless account reconciliation", href: `/club/payments/gocardless-reconciliation${q}` }] : []), { label: "Checkout attempts", href: `/club/payments?org=${encodeURIComponent(context.organisation.id)}&view=attempts` }] : []),
      ...(context.navigation.cashControls ? [{ label: "Cash close & verification", href: `/club/shop?org=${encodeURIComponent(context.organisation.id)}&view=cash&till=close` }, { label: "Cash approvals", href: `/club/shop?org=${encodeURIComponent(context.organisation.id)}&view=cash-review` }, { label: "Physical cash collections", href: `/club/payments/cash-collections${q}` }] : []),
      ...(context.navigation.cashTill ? [{ label: "Till history & refunds", href: `/club/shop?org=${encodeURIComponent(context.organisation.id)}&view=cash&till=log` }] : []),
      ...(canManageGlowZone ? [{ label: "Glow Zone reporting & balances", href: `/club/sunbeds?org=${encodeURIComponent(context.organisation.id)}&view=management` }] : []),
      ...(context.navigation.reports ? [{ label: "Refunds & Audit", href: `/club/reports${q}` }] : []),
    ] },
    { title: sectionLabels.staff, key: "staff", items: [
      ...(context.navigation.staff ? [{ label: "Staff & permissions", href: `/club/staff${q}` }] : []),
      ...(context.navigation.workReview ? [{ label: "Work submissions", href: `/club/work/review${q}` }] : []),
      ...(canClassSetup ? [{ label: "Recurring classes, rota & checks", href: `/club/classes/setup${q}` }] : []),
    ] },
    { title: sectionLabels.membership, key: "membership", items: [
      ...(context.navigation.memberships ? [{ label: "Membership administration", href: `/club/memberships${q}` }] : []),
      ...(context.organisation.slug === "madhouse-gym" ? [] : canImport ? [{ label: "Member imports", href: `/club/members/import${q}` }] : []),
    ] },
    { title: sectionLabels.shop, key: "shop", items: [
      ...(systemAdminContext ? [{ label: "Price match requests", href: `/club/price-matches${q}` }] : []),
      ...(canManageOrders ? [{ label: "Customer orders & payments", href: `/club/orders${q}` }] : []),
      ...(context.organisation.slug === "madhouse-gym" ? [] : context.navigation.suppliers ? [{ label: "Supplier catalogue", href: `/club/shop/supplier-catalogue${q}` }] : []),
      ...(context.navigation.promotions ? [{ label: "Products & pricing", href: `/club/products${q}` }, { label: "Website Shop", href: `/club/website-shop${q}` }, { label: "Promotions & offers", href: `/club/promotions${q}` }] : []),
      ...(canManagePricing ? [{ label: "Product reporting categories", href: `/club/products/reporting-categories${q}` }] : []),
    ] },
    { title: sectionLabels.venues, key: "venues", items: [
      ...(context.navigation.venues ? [{ label: "Venues & settings", href: `/club/locations${q}` }] : []),
      ...(context.organisation.slug === "madhouse-gym" ? [] : context.navigation.staff ? [{ label: "Shared stations", href: `/club/stations${q}` }] : []),
      ...(context.navigation.services ? [{ label: "Services & configuration", href: `/club/services${q}` }] : []),
    ] },
  ].filter(group => group.items.length > 0);
  const params = await searchParams;
  const requestedSection = params?.section && sectionLabels[params.section] ? params.section : undefined;
  const selectedGroup = requestedSection ? groups.find(group => group.key === requestedSection) : undefined;
  const visibleGroups = requestedSection ? (selectedGroup ? [selectedGroup] : []) : groups;
  return <AppShell className="module-page club-page club-management-home">
    <PageHeader title={selectedGroup?.title ?? "Management"} />
    <ClubSectionNav organisation={context.organisation} role={context.role} contexts={context.availableContexts} systemAdministrator={Boolean(systemAdminContext)} />
    {visibleGroups.length ? <div className="club-management-groups">{visibleGroups.map(group => <Surface key={group.key} className={`club-management-card club-management-card-${group.key}`}>{!selectedGroup ? <h2>{group.title}</h2> : null}{sectionDescriptions[group.key] ? <p className="club-management-description">{sectionDescriptions[group.key]}</p> : null}<div className="club-management-links">{group.items.map((item,index) => <Link key={`${item.label}:${index}`} href={item.href} aria-label={item.label}><span>{item.label}</span><svg aria-hidden="true" viewBox="0 0 16 16"><path d="m6 3 5 5-5 5" /></svg></Link>)}</div></Surface>)}</div> : <EmptyState title="No actions available">Your current management permissions do not include actions in this section.</EmptyState>}
    {!selectedGroup && systemAdminContext ? <Surface className="club-management-card club-system-admin-entry"><h2>System Administration</h2><p className="club-management-description">Technical configuration, migrations and diagnostics.</p><Link href={`/club/management/system-administration${q}`} aria-label="System Administration"><span>Open System Administration</span><svg aria-hidden="true" viewBox="0 0 16 16"><path d="m6 3 5 5-5 5" /></svg></Link></Surface> : null}
    <AppNav />
  </AppShell>;
}
