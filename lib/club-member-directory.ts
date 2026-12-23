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
  accessState?: string;
  membershipActive?: boolean;
  r12Linked?: boolean;
  accountVerified?: boolean;
  credentialIssued?: boolean;
  accessEligible?: boolean;
  imported: boolean;
};
export type ClubDirectoryFilters = {
  query: string;
  status: string;
  access: string;
  home: string;
  plan: string;
  arrearsUserIds: ReadonlySet<string>;
};

export function clubMembershipHasExpiredActiveDates(status: string | undefined, startsAt: string | undefined, endsAt: string | undefined, nowMs = Date.now()) {
  if (status !== "active" || !startsAt || !endsAt) return false;
  const start = Date.parse(startsAt);
  const end = Date.parse(endsAt);
  return Number.isFinite(start) && Number.isFinite(end) && start <= nowMs && end <= nowMs;
}

export function clubMembershipStatusMatches(status: string | undefined, filter: string, userId?: string, arrearsUserIds: ReadonlySet<string> = new Set()) {
  if (filter === "all") return true;
  if (filter === "arrears") return Boolean(userId && arrearsUserIds.has(userId));
  const value = (status ?? "").toLowerCase();
  if (filter === "active") return ["active", "lifetime"].includes(value);
  if (filter === "lapsed" || filter === "expired") return ["expired", "lapsed"].includes(value);
  if (filter === "former") return ["ended", "former", "inactive"].includes(value);
  if (filter === "cancelled") return value === "cancelled";
  if (filter === "lifetime") return value === "lifetime";
  if (filter === "pending_review") return ["", "pending", "pending_review", "needs_review", "unmapped"].includes(value);
  if (filter === "inactive") return ["paused", "suspended", "inactive"].includes(value);
  return value === filter;
}

/** Expired source records become Former only after the agreed two-month window. */
export function clubDirectoryMembershipStatus(status: string | undefined, endsAt?: string, now = new Date(), isLifetime = false): string {
  const value = (status ?? "").toLowerCase();
  if (value === "cancelled") return "cancelled";
  if (["ended", "former"].includes(value)) return "former";
  if (value === "active" && isLifetime) return "lifetime";
  if (value === "active" && endsAt && Date.parse(endsAt) <= now.getTime()) return "expired";
  if (!["expired", "lapsed"].includes(value) || !endsAt) return value;
  const expiry = new Date(`${endsAt.slice(0, 10)}T00:00:00.000Z`);
  if (!Number.isFinite(expiry.getTime())) return "lapsed";
  const cutoff = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 2, now.getUTCDate()));
  return expiry < cutoff ? "former" : "lapsed";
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
    || (filters.access === "linked" && row.r12Linked === true)
    || (filters.access === "credential_issued" && row.credentialIssued === true)
    || (filters.access === "access_eligible" && row.accessEligible === true);
  return (!term || searchable.includes(term) || (digits.length >= 4 && phoneDigits.includes(digits)))
    && clubMembershipStatusMatches(row.status, filters.status, row.userId, filters.arrearsUserIds)
    && accessMatches
    && (filters.home === "all" || row.homeId === filters.home)
    && (filters.plan === "all" || row.plan === filters.plan);
}

export function compareClubMemberDirectoryRows(a: ClubDirectoryRow, b: ClubDirectoryRow, field: ClubDirectorySortField, direction: "asc" | "desc") {
  const left = field === "name" ? a.displayName : field === "home" ? a.homeName ?? "" : field === "plan" ? a.plan ?? "" : field === "status" ? a.status ?? "" : a.endsAt ?? "";
  const right = field === "name" ? b.displayName : field === "home" ? b.homeName ?? "" : field === "plan" ? b.plan ?? "" : field === "status" ? b.status ?? "" : b.endsAt ?? "";
  return left.localeCompare(right, "en-GB", { sensitivity: "base", numeric: true }) * (direction === "asc" ? 1 : -1);
}

export function clubDirectoryPageCount(total: number, pageSize: number) {
  return Math.max(1, Math.ceil(Math.max(0, total) / Math.max(1, pageSize)));
}
