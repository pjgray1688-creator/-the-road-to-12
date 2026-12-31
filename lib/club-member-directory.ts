export type ClubDirectorySortField = "name" | "home" | "plan" | "status" | "ends";
export type ClubDirectoryRow = {
  displayName: string;
  email?: string;
  phone?: string;
  ref: string;
  plan?: string;
  status?: string;
  endsAt?: string;
  homeId?: string;
  homeName?: string;
  userId?: string;
  customerId?: string;
  paymentMethod?: "cash" | "in_gym_card" | "stripe" | "gocardless" | "bank_transfer" | "unconfirmed";
  accessState?: string;
  /** Canonical access-projection reason, when the projection has been loaded. */
  accessReason?: string;
  membershipActive?: boolean;
  r12Linked?: boolean;
  accountVerified?: boolean;
  credentialIssued?: boolean;
  accessEligible?: boolean;
  /** Fresh Madhouse door projection result; this takes precedence over stored end dates. */
  projectedAccessAllowed?: boolean;
  imported: boolean;
};
export type ClubDirectoryFilters = {
  query: string;
  status: string;
  access: string;
  home: string;
  plan: string;
  arrearsUserIds: ReadonlySet<string>;
  arrearsCustomerIds?: ReadonlySet<string>;
  graceUserIds?: ReadonlySet<string>;
  graceCustomerIds?: ReadonlySet<string>;
  paymentMethod?: string;
};
export type DirectoryBillingRow = { user_id?: string; customer_id?: string; state?: string; next_due_at?: string; grace_expires_at?: string };

/** Only due, unpaid lifecycle rows participate in directory recovery filters. */
export function currentDirectoryBillingRows(rows: readonly DirectoryBillingRow[], now = Date.now()) {
  return rows.filter(row => typeof row.next_due_at === "string" && Number.isFinite(Date.parse(row.next_due_at))
    && Date.parse(row.next_due_at) <= now
    && ["due", "failed", "grace", "overdue", "retry_scheduled"].includes(String(row.state)));
}

export function currentDirectoryGraceRows(rows: readonly DirectoryBillingRow[], now = Date.now()) {
  return rows.filter(row => ["grace", "retry_scheduled"].includes(String(row.state))
    && typeof row.grace_expires_at === "string" && Number.isFinite(Date.parse(row.grace_expires_at))
    && Date.parse(row.grace_expires_at) > now);
}

export function clubMembershipHasExpiredActiveDates(status: string | undefined, startsAt: string | undefined, endsAt: string | undefined, nowMs = Date.now()) {
  if (status !== "active" || !startsAt || !endsAt) return false;
  const start = Date.parse(startsAt);
  const end = Date.parse(endsAt);
  return Number.isFinite(start) && Number.isFinite(end) && start <= nowMs && end <= nowMs;
}

export function clubMembershipStatusMatches(status: string | undefined, filter: string, userId?: string, arrearsUserIds: ReadonlySet<string> = new Set(), customerId?: string, arrearsCustomerIds: ReadonlySet<string> = new Set(), graceUserIds: ReadonlySet<string> = new Set(), graceCustomerIds: ReadonlySet<string> = new Set(), projectedAccessAllowed = false, accessReason?: string) {
  if (filter === "all") return true;
  const value = (status ?? "").toLowerCase();
  const hasArrears = Boolean((userId && arrearsUserIds.has(userId)) || (customerId && arrearsCustomerIds.has(customerId)));
  const inGrace = Boolean((userId && graceUserIds.has(userId)) || (customerId && graceCustomerIds.has(customerId)));
  // Lapsed is a payment-recovery view. Members can also appear in Active while
  // their verified seven-day/retry grace still permits access.
  if (filter === "lapsed") return hasArrears && ["active", "expired", "lapsed"].includes(value);
  if (filter === "grace") return inGrace;
  if (filter === "access_suspended") return accessReason === "payment_action_required";
  if (filter === "active") return (["active", "lifetime"].includes(value) && (!hasArrears || inGrace || projectedAccessAllowed)) || inGrace;
  if (filter === "expired") return ["expired", "lapsed"].includes(value);
  if (filter === "cancelled") return value === "cancelled";
  if (filter === "arrears") return hasArrears;
  if (filter === "former") return ["ended", "former", "inactive"].includes(value);
  if (filter === "lifetime") return value === "lifetime";
  if (filter === "pending_review") return ["", "pending", "pending_review", "needs_review", "unmapped"].includes(value);
  if (filter === "inactive") return ["paused", "suspended", "inactive"].includes(value);
  return value === filter;
}

/** Expired source records become Former only after the agreed two-month window. */
export function clubDirectoryMembershipStatus(status: string | undefined, endsAt?: string, now = new Date(), isLifetime = false, inGrace = false, projectedAccessAllowed = false): string {
  const value = (status ?? "").toLowerCase();
  if (value === "cancelled") return "cancelled";
  // The canonical door projection is authoritative for effective access. Some
  // imported memberships retain an old expired status while verified paid
  // coverage (or bounded grace) remains valid in that projection.
  if (projectedAccessAllowed) return isLifetime ? "lifetime" : "active";
  if (["ended", "former"].includes(value)) return "former";
  if (value === "active" && isLifetime) return "lifetime";
  if (value === "active" && inGrace) return "active";
  if (value === "active" && endsAt && Date.parse(endsAt) <= now.getTime()) return "expired";
  if (["expired", "lapsed", "ended", "former", "inactive"].includes(value)) return "expired";
  return value;
}

/** Apply only the selected membership's canonical lifecycle label; access remains a separate projection fact. */
export function applyCanonicalMembershipLifecycle<T extends { id: string; status: string }>(
  memberships: readonly T[],
  projection: { membership_id?: unknown; membership_lifecycle_status?: unknown } | undefined,
): T[] {
  const membershipId = typeof projection?.membership_id === "string" ? projection.membership_id : undefined;
  const status = typeof projection?.membership_lifecycle_status === "string" ? projection.membership_lifecycle_status : undefined;
  if (!membershipId || !status) return [...memberships];
  return memberships.map(item => item.id === membershipId ? { ...item, status } : item);
}

export function clubMembershipIsCurrent(status: string | undefined, startsAt: string, endsAt?: string, now = new Date()) {
  return status === "active" && Date.parse(startsAt) <= now.getTime()
    && (!endsAt || Date.parse(endsAt) > now.getTime());
}

export type PrimaryMembershipCandidate = { id?: string; status?: string; startsAt: string; endsAt?: string | null; isLifetime?: boolean };

/** Select the most recent effective contract when history contains overlapping or superseded rows. */
export function selectPrimaryClubMembership<T extends PrimaryMembershipCandidate>(memberships: T[], now = new Date()): T | undefined {
  const dated = memberships.filter(item => {
    const start = Date.parse(item.startsAt);
    const end = item.endsAt ? Date.parse(item.endsAt) : Number.POSITIVE_INFINITY;
    return Number.isFinite(start) && start <= now.getTime() && end > now.getTime()
      && (item.status === "active" || item.status === "paused");
  });
  const active = dated.filter(item => item.status === "active");
  const candidates = active.length ? active : dated;
  return [...candidates].sort((a, b) => Date.parse(b.startsAt) - Date.parse(a.startsAt)
    || (b.isLifetime === true ? 1 : 0) - (a.isLifetime === true ? 1 : 0)
    || (Date.parse(b.endsAt ?? "9999-12-31") || 0) - (Date.parse(a.endsAt ?? "9999-12-31") || 0)
    || String(a.id ?? "").localeCompare(String(b.id ?? "")))[0];
}

/** Keep expired contracts addressable by authorised staff after access dates lapse. */
export function selectMembershipForManagement<T extends PrimaryMembershipCandidate>(memberships: T[], now = new Date()): T | undefined {
  return selectPrimaryClubMembership(memberships, now) ?? [...memberships]
    .filter(item => ["active", "paused", "expired"].includes(item.status ?? "")
      && Number.isFinite(Date.parse(item.startsAt)) && Date.parse(item.startsAt) <= now.getTime())
    .sort((a, b) => Date.parse(b.startsAt) - Date.parse(a.startsAt)
      || (Date.parse(b.endsAt ?? "9999-12-31") || 0) - (Date.parse(a.endsAt ?? "9999-12-31") || 0)
      || String(a.id ?? "").localeCompare(String(b.id ?? "")))[0];
}

export function formatClubMemberDisplayName(value?: string) {
  // Presentation-only cleanup: preserve Unicode spelling and letter case.
  return value?.normalize("NFC").trim().replace(/\s+/g, " ") || "Member";
}

export function matchesClubMemberDirectoryFilters(row: ClubDirectoryRow, filters: ClubDirectoryFilters) {
  const normalise = (value: string) => value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[’']/g, "").toLocaleLowerCase("en-GB").replace(/\s+/g, " ").trim();
  const term = normalise(filters.query);
  const searchable = normalise(`${row.displayName} ${row.email ?? ""} ${row.phone ?? ""} ${row.ref}`);
  const digits = filters.query.replace(/\D/g, "");
  const phoneDigits = (row.phone ?? "").replace(/\D/g, "");
  const accessMatches = filters.access === "all"
    || (filters.access === "active_membership" && row.membershipActive === true)
    || (filters.access === "payment_suspended" && row.accessReason === "payment_action_required")
    || (filters.access === "linked" && row.r12Linked === true)
    || (filters.access === "credential_issued" && row.credentialIssued === true)
    || (filters.access === "access_eligible" && row.accessEligible === true);
  // A global search intentionally spans lifecycle states; the status selector
  // remains the default browsing filter when the search field is empty.
  const statusFilter = term ? "all" : filters.status;
  return (!term || searchable.includes(term) || (digits.length >= 4 && phoneDigits.includes(digits)))
    && clubMembershipStatusMatches(row.status, statusFilter, row.userId, filters.arrearsUserIds, row.customerId, filters.arrearsCustomerIds, filters.graceUserIds, filters.graceCustomerIds, row.projectedAccessAllowed, row.accessReason)
    && accessMatches
    && (filters.home === "all" || row.homeId === filters.home)
    && (filters.plan === "all" || row.plan === filters.plan)
    && (!filters.paymentMethod || filters.paymentMethod === "all" || row.paymentMethod === filters.paymentMethod);
}

export function compareClubMemberDirectoryRows(a: ClubDirectoryRow, b: ClubDirectoryRow, field: ClubDirectorySortField, direction: "asc" | "desc") {
  const left = field === "name" ? a.displayName : field === "home" ? a.homeName ?? "" : field === "plan" ? a.plan ?? "" : field === "status" ? a.status ?? "" : a.endsAt ?? "";
  const right = field === "name" ? b.displayName : field === "home" ? b.homeName ?? "" : field === "plan" ? b.plan ?? "" : field === "status" ? b.status ?? "" : b.endsAt ?? "";
  return left.localeCompare(right, "en-GB", { sensitivity: "base", numeric: true }) * (direction === "asc" ? 1 : -1);
}

export function clubDirectoryPageCount(total: number, pageSize: number) {
  return Math.max(1, Math.ceil(Math.max(0, total) / Math.max(1, pageSize)));
}
