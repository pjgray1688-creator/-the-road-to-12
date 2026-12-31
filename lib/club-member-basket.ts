export type MemberBasketIntent = Record<string, number>;

export function adjustMemberBasketQuantity(current: MemberBasketIntent, productId: string, delta: number, maximum = 999): MemberBasketIntent {
  const quantity = Math.min(maximum, (current[productId] ?? 0) + delta);
  if (!Number.isSafeInteger(quantity) || maximum < 1 || quantity <= 0) {
    if (!(productId in current)) return current;
    const next = { ...current };
    delete next[productId];
    return next;
  }
  return { ...current, [productId]: quantity };
}

/** Read the already-authoritative promotion evidence for basket presentation. */
export function winterBundleSavingMinor(applied: unknown[]): number {
  return applied.reduce<number>((total, value) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return total;
    const promotion = value as Record<string, unknown>;
    if (promotion.promotion_name !== "Madhouse Winter Hoodie + T-Shirt") return total;
    const saving = Number(promotion.applied_saving_minor ?? promotion.saving_minor ?? 0);
    return total + (Number.isSafeInteger(saving) && saving > 0 ? saving : 0);
  }, 0);
}

/** Reads the server-applied single-use Golden Ticket voucher for display only. */
export function goldenTicketSavingMinor(applied: unknown[]): number {
  return applied.reduce<number>((total, value) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return total;
    const promotion = value as Record<string, unknown>;
    if (promotion.effect_type !== "golden_ticket") return total;
    const saving = Number(promotion.applied_saving_minor ?? promotion.saving_minor ?? 0);
    return total + (Number.isSafeInteger(saving) && saving > 0 ? saving : 0);
  }, 0);
}

/** Basket persistence stores only the member's product/quantity intent. */
export function memberBasketStorageKey(organisationId: string, userId: string) {
  return `r12:member-basket:${organisationId}:${userId}`;
}

export function memberBasketCheckoutKeyStorageKey(organisationId: string, userId: string) {
  return `${memberBasketStorageKey(organisationId, userId)}:checkout-key`;
}

export function readMemberBasketCheckoutKey(storage: Pick<Storage, "getItem"> | undefined, key: string) {
  if (!storage) return "";
  try {
    const value = storage.getItem(key) ?? "";
    return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value) ? value : "";
  } catch { return ""; }
}

export function writeMemberBasketCheckoutKey(storage: Pick<Storage, "setItem" | "removeItem"> | undefined, key: string, value?: string) {
  if (!storage) return;
  try {
    if (value && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)) storage.setItem(key, value);
    else storage.removeItem(key);
  } catch { /* Storage can be unavailable in private browsing. */ }
}

export function sanitiseMemberBasket(value: unknown, sellableProductIds?: ReadonlySet<string>, maximumQuantities?: ReadonlyMap<string, number>): MemberBasketIntent {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const result: MemberBasketIntent = {};
  for (const [productId, quantity] of Object.entries(value as Record<string, unknown>)) {
    if (sellableProductIds && !sellableProductIds.has(productId)) continue;
    if (!/^[-\w]{1,128}$/.test(productId) || typeof quantity !== "number" || !Number.isSafeInteger(quantity) || quantity < 1 || quantity > 999) continue;
    result[productId] = Math.min(quantity, maximumQuantities?.get(productId) ?? quantity);
  }
  return result;
}

export function readMemberBasket(storage: Pick<Storage, "getItem"> | undefined, key: string, sellableProductIds?: ReadonlySet<string>, maximumQuantities?: ReadonlyMap<string, number>) {
  if (!storage) return {};
  try {
    const raw = storage.getItem(key);
    return raw ? sanitiseMemberBasket(JSON.parse(raw), sellableProductIds, maximumQuantities) : {};
  } catch { return {}; }
}

export function writeMemberBasket(storage: Pick<Storage, "setItem" | "removeItem"> | undefined, key: string, basket: MemberBasketIntent) {
  if (!storage) return;
  try {
    if (Object.keys(basket).length) storage.setItem(key, JSON.stringify(basket));
    else storage.removeItem(key);
  } catch { /* Storage can be unavailable in private browsing. */ }
}
