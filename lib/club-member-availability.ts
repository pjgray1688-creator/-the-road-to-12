import { isProductOnChannel, type ClubCommerceProduct } from "./club-commerce";

export type MemberAvailabilityState = "IN_GYM" | "PROGRAMME" | "OTHER_GYM" | "SUPPLIER_ORDER" | "UNAVAILABLE";

/** Resolves customer-visible fulfilment without exposing operational stock values. */
export function resolveMemberProductAvailability(input: {
  availableLocalQuantity?: number | null;
  supplierOrderable: boolean;
}): MemberAvailabilityState {
  if ((input.availableLocalQuantity ?? 0) > 0) return "IN_GYM";
  return input.supplierOrderable ? "SUPPLIER_ORDER" : "UNAVAILABLE";
}

export function memberAvailabilityLabel(state: MemberAvailabilityState): string {
  return state === "IN_GYM" ? "In gym now" : state === "PROGRAMME" ? "Available to enrol" : state === "OTHER_GYM" ? "Available at another gym" : state === "SUPPLIER_ORDER" ? "Available to order" : "Unavailable";
}

export function memberProductFulfilmentLabel(state: MemberAvailabilityState, madeToOrder = false): string {
  if (state === "UNAVAILABLE") return memberAvailabilityLabel(state);
  return madeToOrder ? "Made to order" : memberAvailabilityLabel(state);
}

export function supplierOrderable(product: ClubCommerceProduct): boolean {
  return product.supplierAvailabilityStatus === "available" && product.supplierMemberOrderable !== false;
}

/** Reception may sell local stock, an available supplier-order unit, or a
 * service, but only when the product is explicitly on the POS channel. */
export function isReceptionProductEligible(product: ClubCommerceProduct): boolean {
  return isProductOnChannel(product, "pos") &&
    (product.stockTracked || product.isServiceProduct === true || supplierOrderable(product));
}
