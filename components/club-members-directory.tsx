"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import type { ClubMemberSummaryRead } from "@/lib/club-operational";
import type { ClubFinanceMemberCounts } from "@/lib/glow-zone-finance";
import { clubDirectoryMembershipStatus, clubDirectoryPageCount, compareClubMemberDirectoryRows, formatClubMemberDisplayName, matchesClubMemberDirectoryFilters, type ClubDirectoryRow, type ClubDirectorySortField } from "@/lib/club-member-directory";
import styles from "./club-members-directory.module.css";

type DirectoryMember = ClubMemberSummaryRead & { phone?: string; paymentMethod?: ClubDirectoryRow["paymentMethod"]; accessReason?: string; membershipLifetime?: boolean; membershipActive?: boolean; r12Linked?: boolean; accountVerified?: boolean; credentialIssued?: boolean; accessEligible?: boolean };
type ImportedMember = { id: string; userId?: string; displayName: string; email?: string; phone?: string; paymentMethod?: ClubDirectoryRow["paymentMethod"]; accessReason?: string; membershipName?: string; membershipStatus?: string; directoryStatus?: string; membershipEndsAt?: string; membershipLifetime?: boolean; membershipActive?: boolean; r12Linked?: boolean; accountVerified?: boolean; credentialIssued?: boolean; accessEligible?: boolean; homeLocation?: { id: string; name: string } };
type SortField = ClubDirectorySortField;
type Props = {
  members: DirectoryMember[];
  organisationId: string;
  customers?: ImportedMember[];
  populationCounts?: ClubFinanceMemberCounts;
  billingStatusAvailable?: boolean;
  arrearsUserIds?: string[];
  arrearsCustomerIds?: string[];
  graceUserIds?: string[];
  graceCustomerIds?: string[];
  paymentMethodsAvailable?: boolean;
  projectedAccessByCustomer?: Record<string, boolean>;
  initialQuery?: string;
  initialStatus?: string;
  initialAccess?: string;
  initialHome?: string;
  initialPlan?: string;
  paymentMethodsByCustomer?: Record<string, NonNullable<ClubDirectoryRow["paymentMethod"]>>;
  initialPaymentMethod?: string;
  initialSort?: SortField;
  initialDirection?: "asc" | "desc";
  initialPage?: number;
};

const pageSize = 25;
const statusOptions = [["active", "Active"], ["grace", "Within grace"], ["lapsed", "Lapsed"], ["access_suspended", "Access suspended"], ["expired", "Expired"], ["cancelled", "Cancelled"], ["lifetime", "Lifetime"], ["all", "All"]] as const;
const labelStatus = (value?: string) => value ? ({ expired: "Expired", lapsed: "Lapsed", cancelled: "Cancelled", ended: "Expired", former: "Expired", lifetime: "Lifetime", grace: "Within grace", access_suspended: "Access suspended" } as Record<string, string>)[value.toLowerCase()] ?? value.replace(/_/g, " ").replace(/\b\w/g, letter => letter.toUpperCase()) : "No current membership";
const formatDate = (value?: string) => value ? new Date(value).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : "—";
const normaliseStatus = (value?: string) => (value ?? "").toLowerCase();
const factLabel = (value: boolean | undefined, yes: string, no: string) => value === undefined ? "Not checked" : value ? yes : no;

type Row = ClubDirectoryRow & {
  key: string; id: string; userId?: string; displayName: string; email?: string; phone?: string; plan?: string;
  status?: string; endsAt?: string; homeId?: string; homeName?: string; ref: string; accessState?: string; imported: boolean;
};

export function ClubMembersDirectory({ members, organisationId, customers = [], populationCounts, billingStatusAvailable = false, arrearsUserIds = [], arrearsCustomerIds = [], graceUserIds = [], graceCustomerIds = [], paymentMethodsAvailable = false, paymentMethodsByCustomer = {}, projectedAccessByCustomer = {}, initialPaymentMethod = "all", initialQuery = "", initialStatus = "active", initialAccess = "all", initialHome = "all", initialPlan = "all", initialSort = "name", initialDirection = "asc", initialPage = 1 }: Props) {
  const router = useRouter();
  const [query, setQuery] = useState(initialQuery);
  const [statusFilter, setStatusFilter] = useState(initialStatus);
  const [accessFilter, setAccessFilter] = useState(initialAccess);
  const [homeFilter, setHomeFilter] = useState(initialHome);
  const [planFilter, setPlanFilter] = useState(initialPlan);
  const [paymentMethodFilter, setPaymentMethodFilter] = useState(initialPaymentMethod);
  const [sortField, setSortField] = useState<SortField>(initialSort);
  const [direction, setDirection] = useState<"asc" | "desc">(initialDirection);
  const [page, setPage] = useState(Math.max(1, initialPage));
  const arrears = useMemo(() => new Set(arrearsUserIds), [arrearsUserIds]);
  const arrearsCustomers = useMemo(() => new Set(arrearsCustomerIds), [arrearsCustomerIds]);
  const graceUsers = useMemo(() => new Set(graceUserIds), [graceUserIds]);
  const graceCustomers = useMemo(() => new Set(graceCustomerIds), [graceCustomerIds]);

  const rows = useMemo<Row[]>(() => [
    ...members.map(member => ({
      key: `member:${member.id}`, id: member.customerId ?? member.id, customerId: member.customerId ?? member.id, userId: member.userId,
      displayName: formatClubMemberDisplayName(member.displayName), email: member.email, phone: member.phone,
      paymentMethod: (member.customerId ? paymentMethodsByCustomer[member.customerId] : undefined) ?? "unconfirmed",
      plan: member.membershipName, status: clubDirectoryMembershipStatus(member.membershipStatus, member.membershipEndsAt, new Date(), member.membershipLifetime, Boolean((member.userId && graceUsers.has(member.userId)) || (member.customerId && graceCustomers.has(member.customerId))), projectedAccessByCustomer[member.customerId ?? member.id] === true), endsAt: member.membershipEndsAt,
      homeId: member.homeLocation?.id, homeName: member.homeLocation?.name,
      ref: (member.customerId ?? member.id).slice(0, 8).toUpperCase(), accessState: member.accessState, accessReason: member.accessReason,
      membershipActive: member.membershipActive, r12Linked: member.r12Linked ?? Boolean(member.userId), accountVerified: member.accountVerified,
      credentialIssued: member.credentialIssued, accessEligible: member.accessEligible, projectedAccessAllowed: projectedAccessByCustomer[member.customerId ?? member.id], imported: false,
    })),
    ...customers.map(customer => ({
      key: `customer:${customer.id}`, id: customer.id, customerId: customer.id, userId: customer.userId, displayName: formatClubMemberDisplayName(customer.displayName),
      paymentMethod: paymentMethodsByCustomer[customer.id] ?? "unconfirmed", accessReason: customer.accessReason,
      email: customer.email, phone: customer.phone, plan: customer.membershipName,
      status: customer.membershipName
        ? clubDirectoryMembershipStatus(customer.membershipStatus ?? customer.directoryStatus, customer.membershipEndsAt, new Date(), customer.membershipLifetime, Boolean((customer.userId && graceUsers.has(customer.userId)) || graceCustomers.has(customer.id)), projectedAccessByCustomer[customer.id] === true)
        : customer.directoryStatus ?? customer.membershipStatus ?? "pending_review",
      endsAt: customer.membershipEndsAt, homeId: customer.homeLocation?.id, homeName: customer.homeLocation?.name,
      ref: customer.id.slice(0, 8).toUpperCase(), membershipActive: customer.membershipActive,
      r12Linked: customer.r12Linked ?? Boolean(customer.userId), accountVerified: customer.accountVerified,
      credentialIssued: customer.credentialIssued, accessEligible: customer.accessEligible, projectedAccessAllowed: projectedAccessByCustomer[customer.id], imported: true,
    })),
  ], [members, customers, graceUsers, graceCustomers, paymentMethodsByCustomer, projectedAccessByCustomer]);

  const homes = useMemo(() => [...new Map(rows.filter(row => row.homeId && row.homeName).map(row => [row.homeId!, row.homeName!])).entries()].sort((a, b) => a[1].localeCompare(b[1])), [rows]);
  const plans = useMemo(() => [...new Set(rows.map(row => row.plan).filter((value): value is string => Boolean(value)))].sort((a, b) => a.localeCompare(b)), [rows]);

  const filtered = useMemo(() => {
    return rows.filter(row => {
      return matchesClubMemberDirectoryFilters(row, { query, status: query.trim() ? "all" : statusFilter, access: accessFilter, home: homeFilter, plan: planFilter, arrearsUserIds: arrears, arrearsCustomerIds: arrearsCustomers, graceUserIds: graceUsers, graceCustomerIds: graceCustomers, paymentMethod: paymentMethodsAvailable ? paymentMethodFilter : "all" });
    }).sort((a, b) => compareClubMemberDirectoryRows(a, b, sortField, direction));
  }, [rows, query, statusFilter, accessFilter, homeFilter, planFilter, paymentMethodFilter, sortField, direction, arrears, arrearsCustomers, graceUsers, graceCustomers, paymentMethodsAvailable]);

  const pageCount = clubDirectoryPageCount(filtered.length, pageSize);
  const safePage = Math.min(page, pageCount);
  const pageRows = filtered.slice((safePage - 1) * pageSize, safePage * pageSize);
  const makeReturnTo = () => {
    const params = new URLSearchParams({ org: organisationId });
    if (query) params.set("q", query);
    if (statusFilter !== "all") params.set("status", statusFilter);
    if (accessFilter !== "all") params.set("access", accessFilter);
    if (homeFilter !== "all") params.set("home", homeFilter);
    if (planFilter !== "all") params.set("plan", planFilter);
    if (paymentMethodFilter !== "all") params.set("payment", paymentMethodFilter);
    if (sortField !== "name") params.set("sort", sortField);
    if (direction !== "asc") params.set("dir", direction);
    if (safePage > 1) params.set("page", String(safePage));
    return `/club/members?${params.toString()}`;
  };
  const rowHref = (row: Row) => {
    const base = row.imported || !row.userId
      ? `/club/members/customer/${encodeURIComponent(row.id)}`
      : `/club/members/${encodeURIComponent(row.userId)}`;
    return `${base}?org=${encodeURIComponent(organisationId)}&returnTo=${encodeURIComponent(makeReturnTo())}`;
  };

  function changeFilter(setter: (value: string) => void, value: string) { setter(value); setPage(1); }
  function sortBy(field: SortField) { if (sortField === field) setDirection(value => value === "asc" ? "desc" : "asc"); else { setSortField(field); setDirection("asc"); } setPage(1); }
  const sortButton = (field: SortField, label: string) => <button type="button" onClick={() => sortBy(field)} aria-label={`Sort by ${label}`} aria-pressed={sortField === field}>{label}<span aria-hidden="true">{sortField === field ? direction === "asc" ? " ↑" : " ↓" : " ↕"}</span></button>;
  const personHref = (row: Row) => rowHref(row);

  return <div className={styles.directory}>
    {organisationId === "fa44592a-1593-4ad3-a621-63a4a4bcbceb" ? <div className={styles.populationSummary} aria-label="Current membership and pass totals">
      {populationCounts ? <><span><strong>{populationCounts.activeMembers.toLocaleString("en-GB")}</strong> active members</span><span><strong>{populationCounts.activeDayPasses?.toLocaleString("en-GB") ?? "—"}</strong> day passes</span><span><strong>{populationCounts.activeWeekPasses?.toLocaleString("en-GB") ?? "—"}</strong> week passes</span><span><strong>{populationCounts.activeAccessHolders?.toLocaleString("en-GB") ?? "—"}</strong> active access holders</span></> : <span role="status">Membership and pass totals unavailable.</span>}
    </div> : null}
    <div className={styles.filters}>
      <label className={styles.searchField}><span className={styles.filterLabel}>Global member search</span><input type="search" aria-label="Search name, email, phone or member reference" placeholder="Name, email, phone or reference" value={query} onChange={event => { setQuery(event.target.value); setPage(1); }} /></label>
      <label><span className={styles.filterLabel}>Membership status</span><select aria-label="Filter membership status" value={statusFilter} onChange={event => changeFilter(setStatusFilter, event.target.value)}>{statusOptions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
      <label><span className={styles.filterLabel}>Payment method</span><select aria-label="Filter payment method" value={paymentMethodFilter} onChange={event => changeFilter(setPaymentMethodFilter, event.target.value)}><option value="all">All payment methods</option><option value="cash">Cash</option><option value="in_gym_card">In-gym card</option><option value="stripe">Stripe</option><option value="gocardless">GoCardless</option><option value="bank_transfer">Bank transfer</option><option value="unconfirmed">Unconfirmed</option></select></label>
      <label><span className={styles.filterLabel}>Home gym</span><select aria-label="Filter home gym" value={homeFilter} onChange={event => changeFilter(setHomeFilter, event.target.value)}><option value="all">All home gyms</option>{homes.map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select></label>
      <label><span className={styles.filterLabel}>Membership or pass type</span><select aria-label="Filter membership or pass type" value={planFilter} onChange={event => changeFilter(setPlanFilter, event.target.value)}><option value="all">All membership and pass types</option>{plans.map(plan => <option key={plan} value={plan}>{plan}</option>)}</select></label>
    </div>
    <div className={styles.statusViews} role="group" aria-label="Member directory views">{statusOptions.map(([value, label]) => <button type="button" key={value} aria-pressed={statusFilter === value} onClick={() => changeFilter(setStatusFilter, value)}>{label}</button>)}</div>
    <div className={styles.mobileFilters}>
      <label className={styles.mobileSearch}><span className={styles.filterLabel}>Global member search</span><input type="search" aria-label="Search name, email, phone or member reference" placeholder="Name, email, phone or reference" value={query} onChange={event => { setQuery(event.target.value); setPage(1); }} /></label>
      <label><span className="sr-only">Filter member access status</span><select aria-label="Filter member access status" value={accessFilter} onChange={event => changeFilter(setAccessFilter, event.target.value)}><option value="all">All access states</option><option value="active_membership">Active membership</option><option value="payment_suspended">Payment access suspended</option><option value="linked">R12 linked</option><option value="credential_issued">PIN or QR issued</option><option value="access_eligible">Access eligible now</option></select></label>
      <label><span className="sr-only">Filter membership</span><select aria-label="Filter membership" value={statusFilter} onChange={event => changeFilter(setStatusFilter, event.target.value)}>{statusOptions.map(([value,label])=><option value={value} key={value}>{label}</option>)}</select></label>
      <label><span className="sr-only">Filter membership or pass type</span><select aria-label="Filter membership or pass type" value={planFilter} onChange={event=>changeFilter(setPlanFilter,event.target.value)}><option value="all">All membership and pass types</option>{plans.map(plan=><option value={plan} key={plan}>{plan}</option>)}</select></label>
      <label><span className="sr-only">Filter payment method</span><select aria-label="Filter payment method" value={paymentMethodFilter} onChange={event=>changeFilter(setPaymentMethodFilter,event.target.value)}><option value="all">All payment methods</option><option value="cash">Cash</option><option value="in_gym_card">In-gym card</option><option value="stripe">Stripe</option><option value="gocardless">GoCardless</option><option value="bank_transfer">Bank transfer</option><option value="unconfirmed">Unconfirmed</option></select></label>
    </div>
    <div className={styles.resultSummary}><strong>{filtered.length.toLocaleString("en-GB")}</strong><span>{filtered.length === 1 ? "member profile" : "member profiles"}</span><span className={styles.mobilePeople}>{filtered.length.toLocaleString("en-GB")} {filtered.length === 1 ? "person" : "people"}</span><span className={`${styles.dataNote} club-member-history-note`}>Imported profiles remain pending review until evidence is reconciled; a profile alone grants no access.</span></div>
    {filtered.length ? <>
      <div className={styles.desktopTableWrap}>
        <table className={styles.table}>
          <thead><tr><th scope="col">{sortButton("name", "Member")}</th><th scope="col">{sortButton("home", "Home gym")}</th><th scope="col">{sortButton("plan", "Membership")}</th><th scope="col">{sortButton("status", "Membership status")}</th><th scope="col">Payment</th><th scope="col">{sortButton("ends", "Renewal / expiry")}</th><th scope="col">Last attendance</th></tr></thead>
          <tbody>{pageRows.map(row => {
            const overdue = row.userId ? arrears.has(row.userId) : false;
            return <tr key={row.key} onClick={() => router.push(personHref(row))}>
              <td><a className={styles.member} href={personHref(row)} onClick={event => event.stopPropagation()}><span className={styles.avatar} aria-hidden="true">{row.displayName.slice(0, 1).toUpperCase()}</span><span><strong>{row.displayName}</strong><small>{row.email ?? row.phone ?? "Contact details unavailable"}</small><small className={styles.reference}>Ref {row.ref}</small></span></a></td>
              <td>{row.homeName ?? <span className={styles.notRecorded}>Not recorded</span>}</td>
              <td>{row.plan ?? <span className={styles.notRecorded}>Membership history</span>}</td>
              <td><span className={styles.status} data-state={normaliseStatus(row.status)}>{labelStatus(row.status)}</span><small className={styles.factLine}>R12 {factLabel(row.r12Linked, "linked", "not linked")}</small><small className={styles.factLine}>Credential {factLabel(row.credentialIssued, "issued", "not issued")}</small><small className={styles.factLine}>{row.accessState === "active" ? "Access active" : row.accessState === "needs_attention" ? "Access needs attention" : "Access unavailable"}</small><small className={styles.factLine}>Eligibility {factLabel(row.accessEligible, "eligible", "not eligible")}</small></td>
              <td><strong>{paymentMethodsAvailable?({cash:"Cash",in_gym_card:"In-gym card",stripe:"Stripe",gocardless:"GoCardless",bank_transfer:"Bank transfer",unconfirmed:"Unconfirmed"} as const)[row.paymentMethod??"unconfirmed"]:"Unavailable"}</strong><small className={styles.factLine}>{billingStatusAvailable ? overdue ? "Payment arrears" : "No open arrears" : "Arrears status unavailable"}</small></td>
              <td>{formatDate(row.endsAt)}</td>
              <td><span className={styles.notRecorded} title="Last attendance is not included in the directory data">—</span></td>
            </tr>;
          })}</tbody>
        </table>
      </div>
      <div className={styles.mobileList}>
        {pageRows.map(row => <a className={styles.mobileRow} key={row.key} href={personHref(row)}><span className={styles.avatar} aria-hidden="true">{row.displayName.slice(0, 1).toUpperCase()}</span><span className={styles.mobileMain}><strong>{row.displayName}</strong><small>{row.plan ?? "Membership history"} · {labelStatus(row.status)}{row.endsAt ? ` · ${formatDate(row.endsAt)}` : ""}{row.homeName ? ` · Home: ${row.homeName}` : ""}</small><em>Membership {factLabel(row.membershipActive, "Active", "Not active")} · R12 {factLabel(row.r12Linked, "Linked", "Not linked")}</em><em>Credential {factLabel(row.credentialIssued, "Issued", "Not issued")} · Access {factLabel(row.accessEligible, "Eligible now", "Not eligible")}</em></span><b aria-hidden="true">›</b></a>)}
      </div>
      <div className={styles.pagination}><span>Showing {((safePage - 1) * pageSize + 1).toLocaleString("en-GB")}–{Math.min(safePage * pageSize, filtered.length).toLocaleString("en-GB")} of {filtered.length.toLocaleString("en-GB")}</span><div><button type="button" disabled={safePage <= 1} onClick={() => setPage(value => Math.max(1, value - 1))}>Previous</button><span>Page {safePage} of {pageCount}</span><button type="button" disabled={safePage >= pageCount} onClick={() => setPage(value => Math.min(pageCount, value + 1))}>Next</button></div></div>
    </> : <p className={styles.empty}>{query || statusFilter !== "all" || accessFilter !== "all" || homeFilter !== "all" || planFilter !== "all" ? "No membership records match these filters." : "No membership records yet."}</p>}
  </div>;
}
