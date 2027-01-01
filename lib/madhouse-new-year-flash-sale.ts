export const MADHOUSE_FLASH_SALE_START = Date.parse("2027-01-01T00:00:00Z");
export const MADHOUSE_FLASH_SALE_END = Date.parse("2027-01-02T00:00:00Z");
export const MADHOUSE_FLASH_SALE_VERSION = "madhouse-new-years-day-2027-12-month-v1";

const eligibleNames = new Set([
  "Standard Monthly",
  "Concession Monthly",
  // The installed public catalogue uses the historical product name "Off Peak".
  // Keep the display-name alias too for environments that have already renamed it.
  "Off Peak",
  "Off-Peak Monthly",
  "Couples Membership",
]);

export function isMadhouseFlashSaleLive(now: number): boolean {
  return now >= MADHOUSE_FLASH_SALE_START && now < MADHOUSE_FLASH_SALE_END;
}

export function isMadhouseFlashSaleProduct(name: string): boolean {
  return eligibleNames.has(name);
}

/** Stripe Checkout expiry is limited to 30 minutes through 24 hours after
 * creation. Refuse a new link in the final 30 minutes instead of returning a
 * session that could remain payable beyond the authoritative offer deadline. */
export function madhouseFlashSaleCheckoutExpiry(nowMs: number, offerEndsAt: string): number {
  const endMs = Date.parse(offerEndsAt);
  const remainingMs = endMs - nowMs;
  if (!Number.isFinite(nowMs) || !Number.isFinite(endMs) || remainingMs < 30 * 60 * 1000 || remainingMs > 24 * 60 * 60 * 1000) {
    throw new Error("The New Year offer is no longer available for a new secure checkout. Please restart joining at the current price.");
  }
  return Math.floor(endMs / 1000);
}

export function madhouseFlashSaleMinimumTotalMinor(recurringAmountMinor: number): number {
  if (!Number.isSafeInteger(recurringAmountMinor) || recurringAmountMinor <= 0) {
    throw new Error("A verified recurring membership amount is required");
  }
  return 100 + recurringAmountMinor * 11;
}

export function madhouseFlashSaleCommitmentEndLabel(now: number): string {
  const end = new Date(now);
  end.setUTCFullYear(end.getUTCFullYear() + 1);
  return new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "Europe/London" }).format(end);
}
