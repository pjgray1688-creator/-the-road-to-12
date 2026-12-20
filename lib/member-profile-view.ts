export type MemberProfileMembership = Record<string, unknown> & { status?: unknown; starts_at?: unknown };

export type MemberProfileMembershipCandidate = {
  id: string;
  status: string;
  startsAt: string;
  endsAt?: string;
  productId: string;
};

/** Select the primary profile membership without treating an expired active record as current access. */
export function selectMemberProfileMembership<T extends MemberProfileMembershipCandidate>(
  values: T[],
  isCurrent: (membership: T) => boolean,
  hasExpiredActiveDates: (membership: T) => boolean,
): T | undefined {
  return values.find(isCurrent)
    ?? values.find(membership => membership.status === "paused")
    ?? values.find(hasExpiredActiveDates);
}

export function splitMemberProfileMemberships(values: unknown): { current: MemberProfileMembership[]; past: MemberProfileMembership[] } {
  const memberships = Array.isArray(values)
    ? values.filter((value): value is MemberProfileMembership => Boolean(value) && typeof value === "object" && !Array.isArray(value))
    : [];
  const current = memberships
    .filter(membership => membership.status === "active" || membership.status === "paused")
    .sort((a, b) => String(b.starts_at ?? "").localeCompare(String(a.starts_at ?? "")));
  const past = memberships
    .filter(membership => membership.status !== "active" && membership.status !== "paused")
    .sort((a, b) => String(b.starts_at ?? "").localeCompare(String(a.starts_at ?? "")));
  return { current, past };
}
