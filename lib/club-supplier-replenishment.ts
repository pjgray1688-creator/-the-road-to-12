export type ReplenishmentAllocation = { locationId: string; quantity: number };

export function validateReplenishmentDraft(quantity: number, allocations: ReplenishmentAllocation[], activeLocationIds: ReadonlySet<string>) {
  if (!Number.isSafeInteger(quantity) || quantity < 1) return { ok: false as const, error: "Enter a final quantity of at least one." };
  if (!allocations.length || allocations.some(item => !Number.isSafeInteger(item.quantity) || item.quantity < 1 || !activeLocationIds.has(item.locationId))) {
    return { ok: false as const, error: "Choose an active destination and enter a positive quantity for every row." };
  }
  if (new Set(allocations.map(item => item.locationId)).size !== allocations.length) return { ok: false as const, error: "Each destination can appear once. Combine its quantity into one row." };
  if (allocations.reduce((sum, item) => sum + item.quantity, 0) !== quantity) return { ok: false as const, error: "Destination quantities must add up to the final ordered quantity." };
  return { ok: true as const };
}
