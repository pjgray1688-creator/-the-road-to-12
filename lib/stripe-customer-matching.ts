import type { StripeMerchantEntity } from "./stripe-merchant";

export type StripeCustomerEvidence = {
  account: StripeMerchantEntity;
  providerCustomerReference: string;
  name: string | null;
  email: string | null;
  phone: string | null;
  metadata: Record<string, string>;
};
export type StripeLocalCustomerEvidence = {
  customerId: string;
  displayName: string;
  email: string | null;
  phone: string | null;
  preferredLocation: string | null;
  sourceRows: Array<{
    fullName: string | null;
    email: string | null;
    explicitMemberId: string | null;
    membershipNumber: string | null;
    legacyReference: string | null;
    homeLocation: string | null;
    householdReference: string | null;
    payerReference: string | null;
  }>;
};
export type StripeIdentityCandidate = {
  customerId: string;
  customerName: string;
  evidence: string[];
  sourceIdentifiers: string[];
  matchBasis: "provider_member_metadata" | "imported_provider_references" | "corroborated_identity" | "manual_verified";
  householdPayerReview: boolean;
  venueCorroborated: boolean;
  ambiguous: boolean;
};

export function stripeBulkEligibility(candidates: StripeIdentityCandidate[]) {
  if (candidates.length !== 1) return { eligible: false, reason: candidates.length ? "More than one R12 identity candidate" : "No evidence-backed candidate" };
  const candidate = candidates[0];
  if (candidate.ambiguous) return { eligible: false, reason: "Identity evidence conflicts or is shared" };
  if (candidate.householdPayerReview) return { eligible: false, reason: "Household or responsible-payer review required" };
  const fullNameAndEmail = candidate.evidence.includes("exact normalized full name") && candidate.evidence.includes("exact normalized email");
  const memberIdWithCorroboration = candidate.matchBasis === "provider_member_metadata"
    && candidate.evidence.some(value => value === "email also matches" || value === "provider and R12 phone numbers match" || value === "venue also matches");
  if (!fullNameAndEmail && !memberIdWithCorroboration) return { eligible: false, reason: "A single suggested match is insufficient; require independent corroboration" };
  return { eligible: true, reason: fullNameAndEmail ? "Exact full name and email; unique, non-household match" : "Exact MemberId plus independent corroboration" };
}

export async function processStripeApprovalBatch<T extends { providerCustomerReference: string }, R extends { ok: boolean; error?: string; code?: string }>(
  records: T[], approve: (record: T) => Promise<R>, limit = 25,
): Promise<Array<T & R>> {
  if (!Number.isInteger(limit) || limit < 1 || limit > 25 || records.length > limit) throw new RangeError("Stripe approval batch exceeds its configured bound");
  const results: Array<T & R> = [];
  for (const record of records) {
    try { results.push({ ...record, ...await approve(record) }); }
    catch { results.push({ ...record, ok: false, error: "Identity revalidation failed; no link was saved." } as T & R); }
  }
  return results;
}

export function stripeApprovalBatches<T>(records: T[], limit = 25): T[][] {
  if (!Number.isInteger(limit) || limit < 1 || limit > 25) throw new RangeError("Stripe approval batch exceeds its configured bound");
  return Array.from({ length: Math.ceil(records.length / limit) }, (_, index) => records.slice(index * limit, (index + 1) * limit));
}

export type StripeCustomerApproval = { account: StripeMerchantEntity; providerCustomerReference: string; customerId: string };

export async function verifyAndSaveStripeApprovalBatch(
  batch: StripeCustomerApproval[],
  providerCustomers: Map<StripeMerchantEntity, StripeCustomerEvidence[]>,
  localCustomers: StripeLocalCustomerEvidence[],
  transactionCustomers: Map<string, Set<string>>,
  save: (approval: StripeCustomerApproval, matchBasis: StripeIdentityCandidate["matchBasis"]) => Promise<{ ok: boolean; error?: string; code?: string }>,
) {
  return processStripeApprovalBatch(batch, async approval => {
    const providerMatches = (providerCustomers.get(approval.account) ?? []).filter(row => row.account === approval.account
      && row.providerCustomerReference === approval.providerCustomerReference);
    const provider = providerMatches[0];
    if (providerMatches.length !== 1 || !provider) return { ok: false, error: "Stripe identity could not be reverified; no link was saved." };
    const candidates = findStripeIdentityCandidates(provider, localCustomers);
    const eligibility = stripeBulkEligibility(candidates);
    const selected = candidates[0];
    const allocatedCustomers = transactionCustomers.get(`${approval.account}:${approval.providerCustomerReference}`) ?? new Set<string>();
    const conflictingAllocation = allocatedCustomers.size > 1 || (allocatedCustomers.size === 1 && !allocatedCustomers.has(approval.customerId));
    if (!eligibility.eligible || conflictingAllocation || !selected || selected.customerId !== approval.customerId) {
      return { ok: false, error: conflictingAllocation ? "Existing transaction allocation conflicts with this customer" : eligibility.reason };
    }
    return save(approval, selected.matchBasis);
  });
}

export function stripeFailedApprovalRecords<T extends { providerCustomerReference: string }, R extends { providerCustomerReference: string; ok: boolean }>(
  records: T[], results: R[],
) {
  const failed = new Set(results.filter(row => !row.ok).map(row => row.providerCustomerReference));
  return records.filter(row => failed.has(row.providerCustomerReference));
}

const normalizeText = (value: string | null | undefined) => (value ?? "").normalize("NFKC")
  .toLocaleLowerCase("en-GB").replace(/[^\p{L}\p{N}]+/gu, " ").trim().replace(/\s+/g, " ");
const normalizeEmail = (value: string | null | undefined) => (value ?? "").normalize("NFKC").trim().toLocaleLowerCase("en-GB");
const normalizePhone = (value: string | null | undefined) => {
  const digits = (value ?? "").replace(/[^0-9]/g, "");
  return digits.length === 12 && digits.startsWith("44") ? `0${digits.slice(2)}` : digits;
};

function branchLocation(branchId: string | undefined): string | null {
  // This is the only production BranchId supplied as verified evidence.
  // Unrecognised IDs stay uncorroborated and require an operator's review.
  return branchId?.trim() === "42925" ? "carlton" : null;
}

export function findStripeIdentityCandidates(
  provider: StripeCustomerEvidence,
  localCustomers: StripeLocalCustomerEvidence[],
): StripeIdentityCandidate[] {
  const email = normalizeEmail(provider.email);
  const name = normalizeText(provider.name);
  const metadataMemberId = normalizeText(provider.metadata.MemberId);
  const expectedVenue = branchLocation(provider.metadata.BranchId);
  const candidates: StripeIdentityCandidate[] = [];
  const emailCustomerCount = email ? localCustomers.filter(local => normalizeEmail(local.email) === email
    || local.sourceRows.some(row => normalizeEmail(row.email) === email)).length : 0;
  let explicitMemberCustomerCount = 0;
  if (metadataMemberId) explicitMemberCustomerCount = localCustomers.filter(local => local.sourceRows.some(row => normalizeText(row.explicitMemberId) === metadataMemberId)).length;
  for (const local of localCustomers) {
    const sourceRows = local.sourceRows;
    const sourceIdentifiers = [...new Set(sourceRows.flatMap(row => [
      row.membershipNumber ? `source membership number ${row.membershipNumber}` : null,
      row.legacyReference ? `Club Manager legacy reference ${row.legacyReference}` : null,
    ].filter((value): value is string => Boolean(value))))];
    const explicitRows = metadataMemberId ? sourceRows.filter(row => normalizeText(row.explicitMemberId) === metadataMemberId) : [];
    const localEmail = normalizeEmail(local.email);
    const providerPhone = normalizePhone(provider.phone);
    const phoneMatches = providerPhone.length >= 7 && providerPhone === normalizePhone(local.phone);
    const localName = normalizeText(local.displayName);
    const sourceName = sourceRows.some(row => normalizeText(row.fullName) === name);
    const sourceEmail = sourceRows.some(row => email && normalizeEmail(row.email) === email);
    const emailMatches = Boolean(email && (localEmail === email || sourceEmail));
    const nameMatches = Boolean(name && (localName === name || sourceName));
    const rowVenue = sourceRows.some(row => {
      const venue = normalizeText(row.homeLocation);
      return expectedVenue === "carlton"
        ? venue.includes("carlton")
        : venue.includes("rotherham");
    });
    const preferredVenue = expectedVenue && normalizeText(local.preferredLocation).includes(expectedVenue);
    const venueCorroborated = Boolean(expectedVenue && (rowVenue || preferredVenue));
    const exactSourceId = explicitRows.length > 0;
    if (exactSourceId) {
      candidates.push({ customerId: local.customerId, customerName: local.displayName,
        evidence: [`Stripe metadata MemberId matches an explicit source MemberId (${metadataMemberId})`, ...(emailMatches ? ["email also matches"] : []),
          ...(phoneMatches ? ["provider and R12 phone numbers match"] : []), ...(venueCorroborated ? ["venue also matches"] : [])],
        sourceIdentifiers,
        matchBasis: "provider_member_metadata", householdPayerReview: sourceRows.some(row => Boolean(row.householdReference || row.payerReference)), venueCorroborated,
        ambiguous: explicitMemberCustomerCount > 1 || emailCustomerCount > 1 });
      continue;
    }
    if (!emailMatches || !nameMatches) continue;
    const rowIsHousehold = sourceRows.some(row => Boolean(row.householdReference || row.payerReference));
    candidates.push({ customerId: local.customerId, customerName: local.displayName,
      evidence: ["exact normalized full name", "exact normalized email", ...(phoneMatches ? ["provider and R12 phone numbers match"] : []),
        ...(venueCorroborated ? ["venue matches provider BranchId"] : []), ...(rowIsHousehold ? ["source records identify a household or responsible payer"] : [])],
      sourceIdentifiers,
      matchBasis: sourceEmail && sourceName ? "imported_provider_references" : "corroborated_identity",
      householdPayerReview: rowIsHousehold, venueCorroborated, ambiguous: emailCustomerCount > 1 });
  }
  return candidates.sort((a, b) => Number(b.venueCorroborated) - Number(a.venueCorroborated)
    || Number(b.evidence.length) - Number(a.evidence.length) || a.customerName.localeCompare(b.customerName));
}

export function stripeCustomerMatchKey(account: StripeMerchantEntity, customerId: string) {
  return `${account}:${customerId}`;
}
