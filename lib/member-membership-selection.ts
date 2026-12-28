export type MembershipSelectionCandidate = { id: string; productId: string; status: string; startsAt: string; endsAt?: string; productName?: string };

export function membershipIsWithinDates(membership: MembershipSelectionCandidate, now = new Date()) {
  if (membership.status === "lifetime") return Date.parse(membership.startsAt) <= now.getTime();
  const startsAt = Date.parse(membership.startsAt);
  const endsAt = membership.endsAt ? Date.parse(membership.endsAt) : Number.POSITIVE_INFINITY;
  return Number.isFinite(startsAt) && startsAt <= now.getTime() && endsAt > now.getTime();
}

export function memberMembershipDisplayStatus(membership: MembershipSelectionCandidate, now = new Date(), accessAllows = false) {
  if (membership.status === "lifetime") return "active";
  if (membership.status === "active" && membership.endsAt && Date.parse(membership.endsAt) <= now.getTime()) return accessAllows ? "active" : "expired";
  if (membership.status === "active" && Date.parse(membership.startsAt) > now.getTime()) return "pending";
  return membership.status;
}

export function mergeCanonicalMemberAccess<T extends { state: string }>(
  existing: T | undefined,
  projection: { state: T["state"]; reason?: string; membershipId?: string; validUntil?: string },
): T & { reason?: string; membershipId?: string; validUntil?: string } {
  return { ...existing, ...projection } as T & { reason?: string; membershipId?: string; validUntil?: string };
}

/** Prefer actual current coverage over a newer or active-but-expired history row. */
export function selectMemberMembership(memberships: MembershipSelectionCandidate[], now = new Date(), preferredMembershipId?: string): MembershipSelectionCandidate | undefined {
  if (!memberships.length) return undefined;
  const starts = (membership: MembershipSelectionCandidate) => Date.parse(membership.startsAt);
  const rank = (membership: MembershipSelectionCandidate) => {
    if (membership.id === preferredMembershipId) return -1;
    if (membership.status === "lifetime" && membershipIsWithinDates(membership, now)) return 0;
    if (membership.status === "active" && membershipIsWithinDates(membership, now)) return 0;
    if (membership.status === "paused" && membershipIsWithinDates(membership, now)) return 1;
    if (membership.status === "active" && starts(membership) > now.getTime()) return 2;
    if (membership.status === "paused" && starts(membership) > now.getTime()) return 3;
    if (membership.status === "active") return 4;
    if (membership.status === "paused") return 5;
    if (membership.status === "expired") return 6;
    if (membership.status === "cancelled") return 7;
    return 8;
  };
  return memberships.slice().sort((a, b) => rank(a) - rank(b)
    || starts(b) - starts(a)
    || b.id.localeCompare(a.id))[0];
}
