import type { ClubOrder } from "./club-commerce";

/** Member purchase history only shows orders with confirmed payment. Failed,
 * abandoned, cancelled and pending checkout attempts remain in Club history. */
export function completedMemberPurchases<T extends Pick<ClubOrder, "status">>(orders: T[]): T[] {
  return orders.filter(order => order.status === "paid" || order.status === "fulfilled");
}
