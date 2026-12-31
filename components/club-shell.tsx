"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useState } from "react";
import type { ClubRole, Organisation } from "@/lib/club";
import styles from "./club-shell.module.css";

type NavigationAccess = { members: boolean; payments: boolean; paymentSetup?: boolean; memberMessages?: boolean; memberInvitations?: boolean; management?: boolean; finance?: boolean; memberships?: boolean; programmes?: boolean; coachDiary?: boolean; promotions?: boolean; suppliers?: boolean; staff?: boolean; venues?: boolean; reports?: boolean; services?: boolean };
type ClubContextOption = { organisation: Organisation; role: ClubRole; navigation?: NavigationAccess };
type NavigationGroup = "Overview" | "Members" | "Shop" | "Classes & PT" | "Daily Operations" | "Management";
type NavigationLink = { label: string; href: string; group: NavigationGroup };

const labelRole = (role: ClubRole) => ({ gym_staff: "Staff", gym_admin: "Admin", owner: "Owner", trainer: "Trainer", member: "Member", guest: "Guest" }[role] ?? role);

function groupForPath(pathname: string): NavigationGroup {
  const path = pathname.startsWith("/club/reviewer") ? `/club${pathname.slice("/club/reviewer".length)}` : pathname;
  if (path === "/club") return "Overview";
  if (path.startsWith("/club/memberships")) return "Management";
  if (path.startsWith("/club/members") || path.startsWith("/club/join")) return "Members";
  if (path.startsWith("/club/payments") || path.startsWith("/club/reports") || path.startsWith("/club/membership-billing") || path.startsWith("/club/products") || path.startsWith("/club/promotions") || path.startsWith("/club/website-shop") || path.startsWith("/club/suppliers") || path.startsWith("/club/staff") || path.startsWith("/club/locations") || path.startsWith("/club/stations") || path.startsWith("/club/services") || path.startsWith("/club/launch-readiness")) return "Management";
  if (path.startsWith("/club/shop")) return "Shop";
  if (path.startsWith("/club/classes") || path.startsWith("/club/schedule") || path.startsWith("/club/programmes/transformation")) return "Classes & PT";
  if (["/club/check-in", "/club/access", "/club/reception", "/club/induction", "/club/checks", "/club/sunbeds", "/club/lock", "/club/station", "/club/work"].some(route => path.startsWith(route))) return "Daily Operations";
  return "Management";
}

export function ClubSectionNav({ organisation, role, contexts = [], locations = [], locationId, roleLabelOverride, systemAdministrator = false }: { organisation: Organisation; role: ClubRole; contexts?: ClubContextOption[]; locations?: Array<{ id: string; name: string; active: boolean }>; locationId?: string; branding?: boolean; roleLabelOverride?: string; systemAdministrator?: boolean }) {
  const router = useRouter();
  const pathname = usePathname();
  const [mobileOpen, setMobileOpen] = useState(false);
  const query = (nextLocationId = locationId) => `?org=${encodeURIComponent(organisation.id)}${nextLocationId ? `&location=${encodeURIComponent(nextLocationId)}` : ""}`;
  const operational = ["trainer", "gym_staff", "gym_admin", "owner"].includes(role);
  const navigation = contexts.find(context => context.organisation.id === organisation.id)?.navigation;
  const membersAllowed = navigation?.members ?? operational;
  const managementAllowed = (navigation?.management ?? false) || systemAdministrator;
  const activeVenues = locations.filter(location => location.active);
  const canAggregate = navigation?.venues ?? false;

  const primaryLinks: NavigationLink[] = operational ? [
    { label: "Overview", href: `/club${query()}`, group: "Overview" },
    ...(membersAllowed ? [{ label: "Members", href: `/club/members${query()}`, group: "Members" as const }] : []),
    { label: "Shop", href: `/club/shop${query()}&view=sell`, group: "Shop" },
    { label: "Classes & PT", href: `/club/classes${query()}`, group: "Classes & PT" },
    { label: "Daily Operations", href: `/club/check-in${query()}`, group: "Daily Operations" },
    ...(managementAllowed ? [{ label: "Management", href: `/club/more${query()}`, group: "Management" as const }] : []),
  ] : [
    { label: "Classes", href: `/club/classes${query()}`, group: "Classes & PT" },
    { label: "Shop", href: `/club/shop${query()}`, group: "Shop" },
    { label: "Membership payments", href: `/club/membership-billing${query()}`, group: "Management" },
  ];

  const activeGroup = groupForPath(pathname);
  const secondaryByGroup: Partial<Record<NavigationGroup, NavigationLink[]>> = operational ? {
    Members: membersAllowed ? [
      { label: "Member directory", href: `/club/members${query()}`, group: "Members" },
      ...(navigation?.memberMessages ? [{ label: "Communications", href: `/club/members/messages${query()}`, group: "Members" as const }] : []),
      ...(navigation?.memberInvitations && organisation.slug === "madhouse-gym" && ["owner", "gym_admin"].includes(role) ? [{ label: "R12 account invitations", href: `/club/members/activation${query()}`, group: "Members" as const }] : []),
      ...(organisation.slug === "madhouse-gym" && ["owner", "gym_admin"].includes(role) ? [{ label: "Concession eligibility", href: `/club/members/concession-eligibility${query()}`, group: "Members" as const }] : []),
    ] : [],
    "Classes & PT": [
      { label: "Classes", href: `/club/classes${query()}`, group: "Classes & PT" },
      { label: "Schedule", href: `/club/schedule${query()}`, group: "Classes & PT" },
      { label: "My work", href: `/club/work${query()}`, group: "Classes & PT" },
      ...(navigation?.coachDiary ? [{ label: "PT diary", href: `/club/classes/diary${query()}`, group: "Classes & PT" as const }] : []),
      ...(navigation?.programmes && organisation.slug === "madhouse-gym" ? [{ label: "Transformations", href: `/club/programmes/transformation${query()}`, group: "Classes & PT" as const }] : []),
    ],
    "Daily Operations": [
      { label: "Check-in", href: `/club/check-in${query()}`, group: "Daily Operations" },
      { label: "Daily checks", href: `/club/checks${query()}`, group: "Daily Operations" },
      ...(navigation?.services ? [{ label: "Glow Zone", href: `/club/sunbeds${query()}`, group: "Daily Operations" as const }] : []),
    ],
    Management: managementAllowed ? [
      { label: "Finance & Payments", href: `/club/more${query()}&section=finance`, group: "Management" },
      ...(navigation?.paymentSetup ? [{ label: "Recurring payment setup", href: `/club/payments/setup${query()}`, group: "Management" as const }] : []),
      ...(navigation?.paymentSetup ? [{ label: "Membership payment review", href: `/club/payments/membership${query()}`, group: "Management" as const }] : []),
      { label: "Staff & Rota", href: `/club/more${query()}&section=staff`, group: "Management" },
      { label: "Membership Administration", href: `/club/more${query()}&section=membership`, group: "Management" },
      { label: "Shop Administration", href: `/club/more${query()}&section=shop`, group: "Management" },
      { label: "Venues & Settings", href: `/club/more${query()}&section=venues`, group: "Management" },
      ...(systemAdministrator ? [{ label: "System Administration", href: `/club/management/system-administration${query()}`, group: "Management" as const }, { label: "Price match requests", href: `/club/price-matches${query()}`, group: "Management" as const }] : []),
    ] : [],
  } : {};
  const secondaryLinks = secondaryByGroup[activeGroup] ?? [];
  const renderPrimary = (mobile = false) => primaryLinks.map(link => <Link href={link.href} key={link.group} aria-current={link.group === activeGroup ? "page" : undefined} className={link.group === activeGroup ? styles.active : undefined} onClick={() => mobile && setMobileOpen(false)}>{link.label}</Link>);
  const renderSecondary = (mobile = false) => secondaryLinks.map(link => {
    const active = link.label === "Transformations" ? pathname.startsWith("/club/programmes/transformation") : pathname === link.href.split("?")[0];
    return <Link href={link.href} key={`${link.label}-${link.href}`} aria-current={active ? "page" : undefined} className={active ? styles.active : undefined} onClick={() => mobile && setMobileOpen(false)}>{link.label}</Link>;
  });

  return <nav className={styles.nav} aria-label="Club navigation">
    <div className={styles.identity}>
      <div className={styles.tenant}><span aria-hidden="true" className={styles.tenantMark} /><span aria-hidden="true" className={styles.multiply}>×</span><div><span className="eyebrow">CLUB OPERATIONS</span><strong>{organisation.name}</strong></div></div>
      <span className={styles.role}>{roleLabelOverride ?? labelRole(role)}</span>
      <button type="button" className={styles.menuButton} aria-expanded={mobileOpen} aria-controls="club-mobile-menu" onClick={() => setMobileOpen(open => !open)}>{mobileOpen ? "Close" : "Menu"}</button>
    </div>
    <div className={styles.contextControls}>{contexts.length > 1 ? <label className={styles.switcher}>Organisation<select aria-label="Choose organisation" defaultValue={organisation.id} onChange={event => router.push(`/club?org=${encodeURIComponent(event.target.value)}`)}>{contexts.map(context => <option key={context.organisation.id} value={context.organisation.id}>{context.organisation.name}</option>)}</select></label> : null}{activeVenues.length ? <label className={styles.switcher}>Venue<select aria-label="Choose operational venue" value={locationId ?? (canAggregate ? "all" : activeVenues[0]?.id)} onChange={event => router.push(`${pathname}${query(event.target.value === "all" ? undefined : event.target.value)}`)}>{canAggregate ? <option value="all">All locations</option> : null}{activeVenues.map(location => <option key={location.id} value={location.id}>{location.name}</option>)}</select></label> : null}</div>
    <div className={styles.primaryNavigation}>{renderPrimary()}</div>
    {secondaryLinks.length ? <div className={styles.secondaryNavigation} aria-label={`${activeGroup} navigation`}>{renderSecondary()}</div> : null}
    {mobileOpen ? <div id="club-mobile-menu" className={styles.mobileMenu}><strong>Club sections</strong>{renderPrimary(true)}{secondaryLinks.length ? <><strong>{activeGroup}</strong>{renderSecondary(true)}</> : null}</div> : null}
  </nav>;
}
