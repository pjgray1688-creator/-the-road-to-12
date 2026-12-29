import type { ClubProduct, ProductEntitlement } from "./club";
import type { ClubRepository } from "./club-repository";

export const MADHOUSE_PRODUCTION_ORGANISATION_ID = "fa44592a-1593-4ad3-a621-63a4a4bcbceb";
export const MADHOUSE_CATALOGUE_BOOTSTRAP_CONFIRMATION = "bootstrap-madhouse-catalogue";

export type CatalogueEntitlement = Omit<ProductEntitlement, "productId">;
export type CatalogueProduct = Omit<ClubProduct, "id" | "organisationId" | "entitlements"> & { entitlements: CatalogueEntitlement[] };
export type CatalogueBootstrapResult = { name: string; status: "created" | "already_matching" | "drift_detected" | "failed" | "requires_migration"; detail?: string };

const gymAccess: CatalogueEntitlement = { entitlementKey: "gym_access", scope: "future_locations" };
const transformation = (weeklyPtCredits: number): CatalogueEntitlement[] => [
  { entitlementKey: "enhanced_training", scope: "organisation" },
  { entitlementKey: "nutrition", scope: "organisation" },
  { entitlementKey: "trainer_managed", scope: "organisation" },
  { entitlementKey: "pt_session_credit", scope: "organisation", allowance: { quantity: weeklyPtCredits, period: "week" } },
  { entitlementKey: "included_class_credit", scope: "organisation", allowance: { quantity: 1, period: "week" } },
];

export const madhouseCatalogue: readonly CatalogueProduct[] = [
  { name: "Gym Day Pass", kind: "membership", priceMinor: 500, currency: "GBP", billing: "one_off", durationDays: 1, sellable: true, entitlements: [gymAccess] },
  { name: "Week Pass", kind: "membership", priceMinor: 1200, currency: "GBP", billing: "one_off", durationDays: 7, sellable: true, entitlements: [gymAccess] },
  { name: "Standard Monthly", kind: "membership", priceMinor: 2700, currency: "GBP", billing: "recurring", sellable: true, entitlements: [gymAccess] },
  { name: "Concession Monthly", kind: "membership", priceMinor: 2200, currency: "GBP", billing: "recurring", sellable: true, entitlements: [gymAccess] },
  { name: "Off Peak", kind: "membership", priceMinor: 1499, currency: "GBP", billing: "recurring", sellable: true, entitlements: [gymAccess] },
  { name: "Couples Membership", kind: "membership", priceMinor: 4500, currency: "GBP", billing: "recurring", sellable: true, entitlements: [gymAccess] },
  { name: "Family Membership", kind: "membership", priceMinor: 0, pricingOnRequest: true, currency: "GBP", billing: "recurring", sellable: false, entitlements: [gymAccess] },
  { name: "Yearly Membership", kind: "membership", priceMinor: 27500, currency: "GBP", billing: "one_off", durationDays: 365, sellable: true, entitlements: [gymAccess] },
  { name: "Transformation Bronze", kind: "transformation", priceMinor: 25000, currency: "GBP", billing: "one_off", durationDays: 70, sellable: true, entitlements: transformation(1) },
  { name: "Transformation Silver", kind: "transformation", priceMinor: 40000, currency: "GBP", billing: "one_off", durationDays: 70, sellable: true, entitlements: transformation(2) },
  { name: "Transformation Gold", kind: "transformation", priceMinor: 52500, currency: "GBP", billing: "one_off", durationDays: 70, sellable: true, entitlements: transformation(3) },
  { name: "Single PT Session", kind: "pt", priceMinor: 3000, currency: "GBP", billing: "one_off", sellable: true, entitlements: [{ entitlementKey: "pt_session_credit", scope: "organisation", allowance: { quantity: 1, period: "block" } }] },
  { name: "10 PT Session Block", kind: "pt", priceMinor: 20000, currency: "GBP", billing: "one_off", sellable: true, entitlements: [{ entitlementKey: "pt_session_credit", scope: "organisation", allowance: { quantity: 10, period: "block" } }] },
  { name: "Golden Ticket Founding Membership", kind: "membership", priceMinor: 50000, currency: "GBP", billing: "one_off", isLifetime: true, sellable: false, entitlements: [gymAccess, { entitlementKey: "discount", scope: "organisation", discount: { percent: 20, period: "month", maxUses: 1 } }] },
] as const;

export type MadhouseMembershipRule = {
  maximumHolders: 1 | 2 | null;
  shared: boolean;
  defaultHouseholdCompositions?: readonly ["2_adults_1_child", "1_adult_2_children"];
  eligibilityVerificationRequired: boolean;
  accessWindows?: readonly [
    { timeZone: "Europe/London"; weekdays: readonly [1, 2, 3, 4, 5]; opensAt: "10:00"; closesAt: "15:00" },
    { timeZone: "Europe/London"; weekdays: readonly [1, 2, 3, 4, 5]; opensAt: "22:00"; closesAt: "03:00" },
  ];
};

/** Public copy mirrors the authoritative database rules installed by the catalogue migration. */
export const madhouseMembershipRules: Readonly<Record<string, MadhouseMembershipRule>> = {
  "Gym Day Pass": { maximumHolders: 1, shared: false, eligibilityVerificationRequired: false },
  "Week Pass": { maximumHolders: 1, shared: false, eligibilityVerificationRequired: false },
  "Standard Monthly": { maximumHolders: 1, shared: false, eligibilityVerificationRequired: false },
  "Concession Monthly": { maximumHolders: 1, shared: false, eligibilityVerificationRequired: true },
  "Off Peak": { maximumHolders: 1, shared: false, eligibilityVerificationRequired: false, accessWindows: [
    { timeZone: "Europe/London", weekdays: [1, 2, 3, 4, 5], opensAt: "10:00", closesAt: "15:00" },
    { timeZone: "Europe/London", weekdays: [1, 2, 3, 4, 5], opensAt: "22:00", closesAt: "03:00" },
  ] },
  "Couples Membership": { maximumHolders: 2, shared: true, eligibilityVerificationRequired: false },
  "Family Membership": { maximumHolders: null, shared: true, defaultHouseholdCompositions: ["2_adults_1_child", "1_adult_2_children"], eligibilityVerificationRequired: false },
  "Yearly Membership": { maximumHolders: 1, shared: false, eligibilityVerificationRequired: false },
};

export function membershipSupportsAdditionalPerson(productName: string | undefined): boolean {
  return productName != null && madhouseMembershipRules[productName]?.shared === true;
}

export function membershipRuleSummary(productName: string): string {
  const rule = madhouseMembershipRules[productName];
  if (!rule) return "Access includes both Madhouse gyms; home gym is a preference only.";
  if (rule.accessWindows) return "Both gyms · Monday–Friday, 10am–3pm and 10pm–3am the following morning · Europe/London.";
  if (rule.eligibilityVerificationRequired) return "Both gyms · concession eligibility is checked by Madhouse staff in the gym after joining.";
  if (rule.maximumHolders === 2) return "Both gyms · covers two linked people on one membership.";
  if (rule.shared) return "Both gyms · covers the people recorded on one existing family contract.";
  return "Access includes both Madhouse gyms; home gym is a preference only.";
}

// Class bookings are PAYG. No membership or transformation class entitlement
// is inferred from catalogue data; package-specific class credits require an
// explicit configured entitlement and transactional consumption flow.

export function materialiseCatalogueProduct(definition: CatalogueProduct, organisationId: string, productId = `catalogue:${definition.name}`): ClubProduct {
  return { ...definition, id: productId, organisationId, entitlements: definition.entitlements.map(entitlement => ({ ...entitlement, productId })) };
}

const canonicalEntitlement = (entitlement: Omit<ProductEntitlement, "productId"> | ProductEntitlement) => JSON.stringify({
  entitlementKey: entitlement.entitlementKey,
  scope: entitlement.scope,
  locationIds: [...(entitlement.locationIds ?? [])].sort(),
  allowance: entitlement.allowance ? { quantity: entitlement.allowance.quantity, period: entitlement.allowance.period } : null,
  discount: entitlement.discount ? { percent: entitlement.discount.percent, period: entitlement.discount.period ?? null, maxUses: entitlement.discount.maxUses ?? null } : null,
});

export function catalogueProductMatches(existing: ClubProduct, expected: CatalogueProduct): boolean {
  const existingEntitlements = (existing.entitlements ?? []).map(canonicalEntitlement).sort();
  const expectedEntitlements = expected.entitlements.map(canonicalEntitlement).sort();
  return existing.name === expected.name && existing.kind === expected.kind && existing.priceMinor === expected.priceMinor && existing.pricingOnRequest === expected.pricingOnRequest && existing.currency === expected.currency && existing.billing === expected.billing && existing.durationDays === expected.durationDays && existing.isLifetime === expected.isLifetime && existing.sellable === expected.sellable && existing.archivedAt === expected.archivedAt && JSON.stringify(existingEntitlements) === JSON.stringify(expectedEntitlements);
}

/** Exact organisation + product name is the only installed stable reconciliation key.
 * Run deliberately and serially; a future unique product code is recommended. */
export async function reconcileMadhouseCatalogue(repository: Pick<ClubRepository, "listProducts" | "createProduct">, organisationId = MADHOUSE_PRODUCTION_ORGANISATION_ID): Promise<CatalogueBootstrapResult[]> {
  const existing = await repository.listProducts(organisationId, true); const results: CatalogueBootstrapResult[] = [];
  for (const definition of madhouseCatalogue) {
    const matches = existing.filter(product => product.name === definition.name);
    if (matches.length > 1) { results.push({ name: definition.name, status: "drift_detected", detail: "duplicate_exact_name" }); continue; }
    if (matches.length === 1) { results.push({ name: definition.name, status: catalogueProductMatches(matches[0], definition) ? "already_matching" : "drift_detected", ...(catalogueProductMatches(matches[0], definition) ? {} : { detail: "catalogue_difference" }) }); continue; }
    // Off Peak must be installed together with its joining charge and
    // database-enforced access windows; never create a bare product here.
    if (definition.name === "Off Peak") { results.push({ name: definition.name, status: "requires_migration", detail: "complete_membership_configuration" }); continue; }
    try {
      const candidate = materialiseCatalogueProduct(definition, organisationId); const { id: _catalogueId, ...createInput } = candidate;
      await repository.createProduct(createInput); results.push({ name: definition.name, status: "created" });
    } catch { results.push({ name: definition.name, status: "failed", detail: "create_failed" }); }
  }
  return results;
}

export function catalogueBootstrapEnabled(value = process.env.R12_CLUB_CATALOGUE_BOOTSTRAP_ENABLED): boolean { return value === "true"; }
