import type { ClubCommerceProduct } from "@/lib/club-commerce";
import type { MemberAvailabilityState } from "@/lib/club-member-availability";

export const MADHOUSE_PAYPAL_ORGANISATION_ID = "fa44592a-1593-4ad3-a621-63a4a4bcbceb";
export type MadhousePayPalBasketKind = "transformation" | "pt_package";

export function authoritativeMadhouseProgrammeOffer(organisationId: string, offer: unknown): { productId: string; priceMinor: number } | null {
  if (organisationId !== MADHOUSE_PAYPAL_ORGANISATION_ID || !offer || typeof offer !== "object") return null;
  const value = offer as Record<string, unknown>;
  const productId = typeof value.product_id === "string" ? value.product_id : "";
  const priceMinor = Number(value.price_minor);
  if (value.available !== true || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(productId) || !Number.isSafeInteger(priceMinor) || priceMinor <= 0) return null;
  return { productId, priceMinor };
}

export function isAuthoritativelyAvailableMadhouseProgramme(product: Pick<ClubCommerceProduct, "id" | "sku">, organisationId: string, offerProductId?: string): boolean {
  return organisationId === MADHOUSE_PAYPAL_ORGANISATION_ID && product.sku === "MH-TRANSFORMATION-10W-2027" && Boolean(offerProductId) && product.id === offerProductId;
}

export function madhouseProgrammeMemberAvailability(product: Pick<ClubCommerceProduct, "id" | "sku">, organisationId: string, offerProductId?: string): MemberAvailabilityState | null {
  return isAuthoritativelyAvailableMadhouseProgramme(product, organisationId, offerProductId) ? "PROGRAMME" : null;
}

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
