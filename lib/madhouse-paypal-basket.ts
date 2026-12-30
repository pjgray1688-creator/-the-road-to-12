import type { ClubCommerceProduct } from "@/lib/club-commerce";
import type { MemberAvailabilityState } from "@/lib/club-member-availability";

export const MADHOUSE_PAYPAL_ORGANISATION_ID = "fa44592a-1593-4ad3-a621-63a4a4bcbceb";
export type MadhousePayPalBasketKind = "transformation" | "pt_package";

export type MadhouseProgrammeOffer = { productId: string; priceMinor: number; earlyBirdPriceMinor?: number; regularPriceMinor?: number; earlyBirdThrough?: string };

export function authoritativeMadhouseProgrammeOffer(organisationId: string, offer: unknown): MadhouseProgrammeOffer | null {
  if (organisationId !== MADHOUSE_PAYPAL_ORGANISATION_ID || !offer || typeof offer !== "object") return null;
  const value = offer as Record<string, unknown>;
  const productId = typeof value.product_id === "string" ? value.product_id : "";
  const priceMinor = Number(value.price_minor);
  if (value.available !== true || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(productId) || !Number.isSafeInteger(priceMinor) || priceMinor <= 0) return null;
  const earlyBirdPriceMinor = Number(value.early_bird_price_minor);
  const regularPriceMinor = Number(value.regular_price_minor);
  const earlyBirdThrough = typeof value.early_bird_through === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value.early_bird_through) ? value.early_bird_through : undefined;
  return {
    productId,
    priceMinor,
    ...(Number.isSafeInteger(earlyBirdPriceMinor) && earlyBirdPriceMinor > 0 ? { earlyBirdPriceMinor } : {}),
    ...(Number.isSafeInteger(regularPriceMinor) && regularPriceMinor > 0 ? { regularPriceMinor } : {}),
    ...(earlyBirdThrough ? { earlyBirdThrough } : {}),
  };
}

export function isMadhouseTransformationProduct(product: Pick<ClubCommerceProduct, "sku">): boolean {
  return product.sku === "MH-TRANSFORMATION-10W-2027";
}

export function isMemberShopServiceProduct(product: Pick<ClubCommerceProduct, "sku" | "isServiceProduct">): boolean {
  return product.isServiceProduct === true || isMadhouseTransformationProduct(product);
}

export function isMadhousePtPackageProduct(product: Pick<ClubCommerceProduct, "sku">): boolean {
  return product.sku?.startsWith("MH-SVC-PT-") === true;
}

export function madhouseProgrammeOfferPresentation(offer: MadhouseProgrammeOffer | undefined) {
  if (!offer || !offer.earlyBirdPriceMinor || !offer.regularPriceMinor || !offer.earlyBirdThrough || offer.earlyBirdPriceMinor >= offer.regularPriceMinor) return null;
  const [year, month, day] = offer.earlyBirdThrough.split("-").map(Number);
  const through = `${day} ${["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"][month - 1] ?? ""} ${year}`;
  return offer.priceMinor === offer.earlyBirdPriceMinor
    ? { earlyBird: true as const, through, regularPriceMinor: offer.regularPriceMinor, savingMinor: offer.regularPriceMinor - offer.earlyBirdPriceMinor }
    : { earlyBird: false as const, through, regularPriceMinor: offer.regularPriceMinor, savingMinor: offer.regularPriceMinor - offer.earlyBirdPriceMinor };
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
