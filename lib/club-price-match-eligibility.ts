import type { ClubCommerceProduct } from "./club-commerce";

type PriceMatchCandidate = Pick<ClubCommerceProduct, "id" | "sku" | "category" | "active" | "sellPriceMinor" | "serviceId" | "isServiceProduct"> & { activeSportsTradeSupplied: boolean };

/** Price matching is limited to an explicit Active Sports Trade catalogue link. */
export function isMemberPriceMatchEligible(product: PriceMatchCandidate): boolean {
  if (!product.activeSportsTradeSupplied || !product.active || product.sellPriceMinor <= 0 || product.isServiceProduct || product.serviceId) return false;
  const category = (product.category ?? "").trim().toLocaleLowerCase();
  const sku = (product.sku ?? "").trim().toLocaleLowerCase();
  if (["membership", "memberships", "pass", "passes", "service", "services"].includes(category)) return false;
  if (sku === "mh-transformation-10w-2027" || /(?:^|[-_])(?:pt|membership|pass)(?:[-_]|$)/.test(sku)) return false;
  return true;
}

/** Only exact, already-selected basket products/variants may be submitted. */
export function memberPriceMatchBasketProducts<T extends PriceMatchCandidate>(products: T[], basket: Record<string, number>): T[] {
  return products.filter(product => basket[product.id] > 0 && isMemberPriceMatchEligible(product));
}

/** The member catalogue RPC includes supplier identity and exact linked variant IDs. */
export function activeSportsTradeCommerceProductIds(rows: Array<{ supplierName: string; variants: Array<{ clubProductId?: string }> }>): string[] {
  return [...new Set(rows
    .filter(row => row.supplierName.trim().replace(/\s+/g, " ").toLocaleLowerCase() === "active sports trade")
    .flatMap(row => row.variants
      .map(variant => variant.clubProductId)
      .filter((id): id is string => Boolean(id))))];
}
