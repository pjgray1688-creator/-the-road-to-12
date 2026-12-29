import type { ClubCommerceProduct } from "@/lib/club-commerce";

export const MADHOUSE_PAYPAL_ORGANISATION_ID = "fa44592a-1593-4ad3-a621-63a4a4bcbceb";
export type MadhousePayPalBasketKind = "transformation" | "pt_package";

export function madhousePayPalRequestKind(isTransformationProduct: boolean, response: Record<string, unknown>): MadhousePayPalBasketKind {
  return isTransformationProduct ? "transformation" : response.request_kind === "transformation" ? "transformation" : "pt_package";
}

/** The member UI only offers the manual PayPal request for a single, unit
 * package. The database RPC independently checks the authoritative product,
 * package rule, price, member and order before it creates a request. */
export function classifyMadhousePayPalBasket(
  organisationId: string,
  lines: Array<{ product: ClubCommerceProduct; quantity: number }>,
): MadhousePayPalBasketKind | null {
  if (organisationId !== MADHOUSE_PAYPAL_ORGANISATION_ID || lines.length !== 1) return null;
  const [{ product, quantity }] = lines;
  if (quantity !== 1 || !product.active || product.currency !== "GBP" || !product.salesChannels?.includes("online")) return null;
  if (product.sku === "MH-TRANSFORMATION-10W-2027") return "transformation";
  if (product.sku?.startsWith("MH-SVC-PT-") && product.isServiceProduct && product.serviceId &&
      (product.serviceCreditQuantity ?? 0) > 0 && !product.stockTracked) return "pt_package";
  return null;
}
