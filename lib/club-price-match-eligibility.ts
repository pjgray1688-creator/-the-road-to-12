import type { ClubCommerceProduct } from "./club-commerce";

export const ACTIVE_SPORTS_SUPPLIER_ID = "4596a9bf-0ce6-49f1-897e-8f0a6d08630c";
type PriceMatchCandidate = Pick<ClubCommerceProduct, "id" | "sku" | "category" | "active" | "sellPriceMinor" | "serviceId" | "isServiceProduct"> & { activeSportsTradeSupplied: boolean };

/** Price matching is limited to an explicit Active Sports Trade catalogue link. */
export function isMemberPriceMatchEligible(product: PriceMatchCandidate): boolean {
  if (!product.activeSportsTradeSupplied || !product.active || product.sellPriceMinor <= 0 || product.isServiceProduct || product.serviceId) return false;
  const category = (product.category ?? "").trim().toLocaleLowerCase();
  const sku = (product.sku ?? "").trim().toLocaleLowerCase();
  if (["apparel", "membership", "memberships", "pass", "passes", "service", "services"].includes(category)) return false;
  if (sku === "mh-transformation-10w-2027" || /(?:^|[-_])(?:pt|membership|pass)(?:[-_]|$)/.test(sku)) return false;
  return true;
}

/** Only exact, already-selected basket products/variants may be submitted. */
export function memberPriceMatchBasketProducts<T extends PriceMatchCandidate>(products: T[], basket: Record<string, number>): T[] {
  return products.filter(product => basket[product.id] > 0 && isMemberPriceMatchEligible(product));
}

/** The member catalogue RPC includes the stable supplier UUID and linked product variant IDs. */
export function activeSportsTradeCommerceProductIds(rows: Array<{ supplierId: string; category?: string; variants: Array<{ clubProductId?: string }> }>): string[] {
  return [...new Set(rows
    .filter(row => row.supplierId === ACTIVE_SPORTS_SUPPLIER_ID && row.category?.trim().toLocaleLowerCase() !== "apparel")
    .flatMap(row => row.variants
      .map(variant => variant.clubProductId)
      .filter((id): id is string => Boolean(id))))];
}
