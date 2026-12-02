const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function parseFinanceLocationFilter(value: string | null | undefined): { locationId: string | null; valid: boolean } {
  const normalized = value?.trim() ?? "";
  if (!normalized) return { locationId: null, valid: true };
  return UUID.test(normalized)
    ? { locationId: normalized, valid: true }
    : { locationId: null, valid: false };
}

export function financeDateRangeIsSupported(from: Date, to: Date): boolean {
  return Number.isFinite(from.getTime()) && Number.isFinite(to.getTime())
    && from <= to && to.getTime() - from.getTime() <= 367 * 24 * 60 * 60 * 1000;
}
