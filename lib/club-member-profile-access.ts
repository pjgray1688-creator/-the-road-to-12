import { MADHOUSE_PRODUCTION_ORGANISATION_ID } from "./madhouse-catalogue";

export type CanonicalMadhouseProfileProjection = {
  access_allowed?: boolean;
  state?: string;
  reason?: string | null;
  membership_id?: string | null;
  valid_from?: string | null;
  valid_until?: string | null;
};

export type CanonicalProfileAccess = {
  accessAllowed: boolean;
  state: "active" | "needs_attention" | "unavailable";
  reason?: string;
  membershipId?: string;
  validFrom?: string;
  validUntil?: string;
};

/** Madhouse profile access mirrors the same effective projection used by Member and door decisions. */
export function canonicalMadhouseProfileAccess(
  organisationId: string,
  projection: CanonicalMadhouseProfileProjection | undefined,
): CanonicalProfileAccess | undefined {
  if (organisationId !== MADHOUSE_PRODUCTION_ORGANISATION_ID) return undefined;
  if (!projection || typeof projection.access_allowed !== "boolean") {
    return { accessAllowed: false, state: "unavailable", reason: "Canonical access status is unavailable." };
  }
  return {
    accessAllowed: projection.access_allowed,
    state: projection.access_allowed ? "active" : projection.state === "needs_attention" ? "needs_attention" : "unavailable",
    ...(projection.reason ? { reason: projection.reason } : {}),
    ...(projection.membership_id ? { membershipId: projection.membership_id } : {}),
    ...(projection.valid_from ? { validFrom: projection.valid_from } : {}),
    ...(projection.valid_until ? { validUntil: projection.valid_until } : {}),
  };
}
