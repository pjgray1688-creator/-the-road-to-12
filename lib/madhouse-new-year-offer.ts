export const MADHOUSE_NEW_YEAR_PROMOTION = {
  startsAt: "2026-12-25T00:00:00Z",
  endsAt: "2027-02-01T00:00:00Z",
  goodieBagUntil: "2027-01-01T00:00:00Z",
} as const;

export function isMembershipPromotionActive(at: number, startsAt: string, endsAt: string) {
  const start = Date.parse(startsAt); const end = Date.parse(endsAt);
  return Number.isFinite(start) && Number.isFinite(end) && at >= start && at < end;
}

export function isGoodieBagCompletionEligible(at: number, goodieBagUntil: string) {
  const boundary = Date.parse(goodieBagUntil);
  return Number.isFinite(boundary) && at < boundary;
}
