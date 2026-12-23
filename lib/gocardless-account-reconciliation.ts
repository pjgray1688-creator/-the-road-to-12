import { GoCardlessRequestError } from "./gocardless-join-provider";
import { createHash } from "node:crypto";
import { nextMembershipBillingDate } from "./membership-payment-coverage";

export type GoCardlessAccountKey = "carlton" | "rotherham";
export type GoCardlessAccountConfig = { account: GoCardlessAccountKey; token: string; webhookSecret: string; environment: "live" | "sandbox"; baseUrl: string };
export type GoCardlessLocalReference = {
  accountKey: GoCardlessAccountKey | null;
  arrangementId: string;
  customerId: string | null;
  membershipId: string;
  providerCustomerReference: string | null;
  providerMandateReference: string | null;
  providerPlanReference?: string | null;
  providerPaymentReferences: string[];
  amountMinor: number;
  currency: string;
  nextDueAt: string;
  state: string;
};
export type GoCardlessResource = { id: string; status: string; customerId: string | null; mandateId: string | null; subscriptionId: string | null; amountMinor: number | null; currency: string | null; chargeDate: string | null; customerResolution?: "direct" | "mandate" | "unresolved" | "conflict"; legacyMemberReference?: string | null; legacyBranchReference?: string | null; createdAt?: string | null; updatedAt?: string | null; nextDueAt?: string | null; frequency?: "weekly" | "monthly" | "quarterly" | "annual" | "other" | null; displayName?: string | null; email?: string | null };
export type GoCardlessReadMetric = { httpStatus: number; pages: number; records: number };
export type GoCardlessMatch = { account: GoCardlessAccountKey; resourceType: "customer" | "mandate" | "subscription" | "payment"; providerId: string; status: string; classification: "matched" | "unmatched" | "ambiguous" | "needs_account_link" | "import_review"; localArrangementIds: string[]; accountCollision: boolean; amountMinor: number | null; currency: string | null; chargeDate: string | null; providerCreatedAt: string | null };
export type GoCardlessProviderGroup = {
  account: GoCardlessAccountKey; customerReference: string; displayName: string | null; email: string | null;
  linkedCustomerId: string | null;
  sourceCustomerId: string | null; sourceLegacyReferences: string[]; sourceMatchState: "exact" | "metadata_review" | "conflict" | "none";
  sourceMemberLabels: string[]; sourceMembershipNames: string[]; sourceBillingAmounts: string[]; sourceBillingIntervals: string[]; sourceNextPaymentDates: string[];
  sourceHouseholdReferences: string[]; sourcePayerReferences: string[];
  identityCandidates: Array<{ customerId: string; memberLabel: string; legacyReference: string | null; evidence: string[]; matchBasis: "provider_member_metadata" | "imported_provider_references" | "corroborated_identity"; bulkSafe: boolean; bulkReviewEligible: boolean; identityGroupKey: string }>;
  identityReviewState: "candidate" | "ambiguous" | "missing_evidence" | "unmatched";
  identityReviewReason: string | null;
  mandates: Array<{ id: string; status: string; sourceMatchState: "exact" | "conflict" | "none"; sourceCustomerIds: string[]; sourceLegacyReferences: string[]; sourceMemberLabels: string[] }>;
  paymentCount: number; paymentStatusCounts: Record<string, number>; totalsByCurrency: Record<string, { paidOutMinor: number; otherStatusMinor: number }>;
};

export type GoCardlessMandateOnlyCandidate = {
  account: GoCardlessAccountKey;
  customerReference: string;
  mandateReference: string;
  importedCustomerId: string;
  legacyReference: string;
  memberLabel: string;
  membershipName: string;
  amountMinor: number;
  currency: "GBP";
  frequency: "weekly" | "monthly" | "quarterly" | "annual";
  nextDueAt: string;
  identityEvidence: "provider_references" | "verified_provider_metadata";
};

export type GoCardlessImportSourceRow = {
  customerId: string | null; memberLabel?: string | null; email?: string | null; memberId?: string | null; membershipNumber?: string | null; membershipRecordId?: string | null; membershipName?: string | null;
  billingAmount?: string | null; billingInterval?: string | null; nextPaymentDate?: string | null;
  householdReference?: string | null; payerReference?: string | null; branchReference?: string | null; homeLocation?: string | null;
  legacyReference: string | null; providerCustomerReference: string | null; providerMandateReference: string | null; evidenceConflict?: boolean; venueEvidenceConflict?: boolean;
};

const scalarText = (value: unknown): string | null => typeof value === "string" && value.trim()
  ? value.trim()
  : typeof value === "number" && Number.isSafeInteger(value) ? String(value) : null;
const textValues = (record: Record<string, unknown>, keys: string[]): string[] =>
  [...new Set(keys.flatMap(key => { const value = scalarText(record[key]); return value ? [value] : []; }))];

/** Read retained import references from normalized values first, with the
 * original raw column names as a fallback. Contradictory normalized/raw refs
 * remain unset and therefore cannot create a mapping candidate. */
export function normalizeGoCardlessImportSourceRow(
  customerId: string | null,
  normalized: Record<string, unknown>,
  raw: Record<string, unknown> = {},
): GoCardlessImportSourceRow {
  const firstName = typeof normalized.firstName === "string" ? normalized.firstName.trim() : "";
  const lastName = typeof normalized.lastName === "string" ? normalized.lastName.trim() : "";
  const normalizedCustomerRef = typeof normalized.providerCustomerReference === "string" ? normalized.providerCustomerReference.trim() : "";
  const rawCustomerRefs = textValues(raw, ["provider_customer_reference", "gocardless_customer_id", "go_cardless_customer_id", "customer_reference"]);
  const rawCustomerRef = rawCustomerRefs.length === 1 ? rawCustomerRefs[0] : null;
  const normalizedMandateRef = typeof normalized.providerSubscriptionReference === "string" ? normalized.providerSubscriptionReference.trim()
    : typeof normalized.providerMandateReference === "string" ? normalized.providerMandateReference.trim() : "";
  const rawMandateRefs = textValues(raw, ["provider_subscription_reference", "provider_mandate_reference", "gocardless_mandate_id", "go_cardless_mandate_id", "mandate_reference"]);
  const rawMandateRef = rawMandateRefs.length === 1 ? rawMandateRefs[0] : null;
  const rawValue = (keys: string[]) => {
    const wanted = new Set(keys.map(key => key.normalize("NFKC").toLocaleLowerCase("en-GB").replace(/[^a-z0-9]/g, "")));
    const found = Object.entries(raw).flatMap(([key, value]) => {
      const text = scalarText(value);
      return wanted.has(key.normalize("NFKC").toLocaleLowerCase("en-GB").replace(/[^a-z0-9]/g, "")) && text ? [text] : [];
    });
    const distinct = [...new Set(found)];
    return distinct.length === 1 ? distinct[0] : null;
  };
  const normalizedMemberId = scalarText(normalized.memberId) ?? "";
  const normalizedMembershipNumber = scalarText(normalized.membershipNumber) ?? "";
  const normalizedMembershipRecordId = scalarText(normalized.membershipRecordId) ?? "";
  return {
    customerId,
    memberLabel: typeof normalized.fullName === "string" ? normalized.fullName.trim() || null : [firstName, lastName].filter(Boolean).join(" ") || null,
    email: typeof normalized.email === "string" ? normalized.email.trim().toLocaleLowerCase("en-GB") || null : null,
    memberId: normalizedMemberId || rawValue(["MemberId", "ClubManagerMemberId", "member_id", "legacy_member_id"]),
    membershipNumber: normalizedMembershipNumber || rawValue(["MembershipNumber", "MembershipNo", "MembershipNumberReference", "membership_number", "membership_no"]),
    membershipRecordId: normalizedMembershipRecordId || rawValue(["MembershipId", "MembershipRecordId", "membership_id", "membership_record_id"]),
    membershipName: typeof normalized.membershipName === "string" ? normalized.membershipName : null,
    billingAmount: typeof normalized.billingAmount === "string" ? normalized.billingAmount : null,
    billingInterval: [normalized.billingInterval, normalized.frequency, raw.billing_interval, raw.billingInterval, raw.frequency, raw.payment_frequency].find(value => typeof value === "string") as string | undefined ?? null,
    nextPaymentDate: typeof normalized.nextPaymentDate === "string" ? normalized.nextPaymentDate : null,
    branchReference: [normalized.branchId, normalized.branchID, normalized.branchReference, raw.branch_id, raw.branchid, raw.branch_reference, raw.clubmanager_branch_id, raw["branch id"], raw["clubmanager branch id"], raw.metadata_branchid].map(scalarText).find((value): value is string => Boolean(value)) ?? null,
    homeLocation: [normalized.homeLocation, normalized.homeGym, raw.home_gym, raw.home_location, raw.venue, raw.location, raw.site].find(value => typeof value === "string" && value.trim()) as string | undefined ?? null,
    householdReference: typeof normalized.householdReference === "string" ? normalized.householdReference : null,
    payerReference: typeof normalized.responsiblePayerReference === "string" ? normalized.responsiblePayerReference : null,
    legacyReference: typeof normalized.legacyReference === "string" ? normalized.legacyReference : null,
    providerCustomerReference: rawCustomerRefs.length > 1 || (normalizedCustomerRef && rawCustomerRef && normalizedCustomerRef !== rawCustomerRef) ? null : normalizedCustomerRef || rawCustomerRef,
    providerMandateReference: rawMandateRefs.length > 1 || (normalizedMandateRef && rawMandateRef && normalizedMandateRef !== rawMandateRef) ? null : normalizedMandateRef || rawMandateRef,
  };
}

/** Resolve an import row to an existing Club customer only through its saved
 * imported_customer_id or the unique ClubManager legacy-reference crosswalk.
 * A disagreement is surfaced as a conflict and never silently reassigned. */
export function resolveGoCardlessImportCustomerIdentity(
  importedCustomerId: string | null,
  legacyReference: string | null,
  identities: Array<{ sourceMemberReference: string; customerId: string }>,
): { customerId: string | null; conflict: boolean } {
  const matches = legacyReference?.trim()
    ? [...new Set(identities.filter(row => row.sourceMemberReference === legacyReference.trim()).map(row => row.customerId))]
    : [];
  if (matches.length > 1) return { customerId: importedCustomerId, conflict: true };
  if (importedCustomerId && matches.length === 1 && importedCustomerId !== matches[0]) return { customerId: importedCustomerId, conflict: true };
  return { customerId: importedCustomerId ?? matches[0] ?? null, conflict: false };
}

/** Current provider lifecycle states are retained as one mutable transaction
 * snapshot keyed by provider account and payment ID. Never emit a second row
 * when confirmed changes to paid_out. */
export type GoCardlessFinancialSnapshot = {
  account: GoCardlessAccountKey;
  providerReference: string;
  customerReference: string;
  mandateReference: string | null;
  subscriptionReference: string | null;
  status: string;
  amountMinor: number;
  currency: string;
  chargeDate: string | null;
  createdAt: string | null;
  updatedAt: string | null;
};

export type GoCardlessPaymentValidationFailure = "invalid_payment_reference" | "missing_customer_reference"
  | "invalid_customer_reference" | "invalid_mandate_reference" | "mandate_not_found"
  | "mandate_ambiguous" | "customer_mandate_mismatch" | "invalid_status"
  | "invalid_amount" | "invalid_currency";
export type GoCardlessPaymentNormalization = { snapshot: GoCardlessFinancialSnapshot; failure: null }
  | { snapshot: null; failure: GoCardlessPaymentValidationFailure };
export type GoCardlessFinancialImportRow = {
  provider_payment_reference: string; provider_customer_reference: string; provider_mandate_reference: string | null;
  provider_subscription_reference: string | null; provider_status: string; amount_minor: number; currency: string;
  charge_date: string | null; provider_created_at: string | null; provider_updated_at: string | null;
  membership_coverage_evidence?: { coverage_start_at: string; coverage_end_at: string; billing_frequency: "weekly" | "fortnightly" | "monthly" | "quarterly" | "annual"; subscription_reference: string };
};
export function prepareGoCardlessFinancialImport(account: GoCardlessAccountKey, payments: GoCardlessResource[], mandates: GoCardlessResource[], subscriptions: GoCardlessResource[] = []) {
  const validationFailures: Partial<Record<GoCardlessPaymentValidationFailure, number>> = {};
  const rows: GoCardlessFinancialImportRow[] = [];
  for (const payment of payments) {
    const normalized = normalizeGoCardlessPaymentSnapshotResult(account, payment, mandates);
    if (!normalized.snapshot) {
      validationFailures[normalized.failure] = (validationFailures[normalized.failure] ?? 0) + 1;
      continue;
    }
    const row = normalized.snapshot;
    const matchingSubscriptions = subscriptions.filter(subscription => subscription.id === row.subscriptionReference
      && subscription.customerId === row.customerReference && subscription.mandateId === row.mandateReference
      && subscription.amountMinor === row.amountMinor && subscription.currency === row.currency
      && ["weekly", "fortnightly", "monthly", "quarterly", "annual"].includes(subscription.frequency ?? ""));
    const subscription = matchingSubscriptions.length === 1 ? matchingSubscriptions[0] : null;
    const periodEnd = row.status === "paid_out" && row.chargeDate && subscription?.frequency
      ? nextMembershipBillingDate(row.chargeDate, subscription.frequency as "weekly" | "fortnightly" | "monthly" | "quarterly" | "annual")
      : null;
    rows.push({
      provider_payment_reference: row.providerReference,
      provider_customer_reference: row.customerReference,
      provider_mandate_reference: row.mandateReference,
      provider_subscription_reference: row.subscriptionReference,
      provider_status: row.status,
      amount_minor: row.amountMinor,
      currency: row.currency,
      charge_date: row.chargeDate,
      provider_created_at: row.createdAt,
      provider_updated_at: row.updatedAt,
      ...(periodEnd && subscription ? { membership_coverage_evidence: {
        coverage_start_at: `${row.chargeDate}T12:00:00.000Z`, coverage_end_at: `${periodEnd}T12:00:00.000Z`,
        billing_frequency: subscription.frequency as "weekly" | "fortnightly" | "monthly" | "quarterly" | "annual",
        subscription_reference: subscription.id,
      } } : {}),
    });
  }
  return { rows, validationFailures, failed: Object.values(validationFailures).reduce((total, count) => total + (count ?? 0), 0) };
}

export const GOCardlessTransactionStatuses = new Set([
  "created", "pending_customer_approval", "pending_submission", "submitted", "confirmed", "paid_out",
  "failed", "cancelled", "charged_back", "refunded", "partially_refunded", "late_failure_settled",
  "customer_approval_denied", "resubmission_requested", "retry_scheduled",
]);

export function normalizeGoCardlessPaymentSnapshot(
  account: GoCardlessAccountKey,
  payment: GoCardlessResource,
  mandates: GoCardlessResource[] = [],
): GoCardlessFinancialSnapshot | null {
  return normalizeGoCardlessPaymentSnapshotResult(account, payment, mandates).snapshot;
}

export function normalizeGoCardlessPaymentSnapshotResult(
  account: GoCardlessAccountKey,
  payment: GoCardlessResource,
  mandates: GoCardlessResource[] = [],
): GoCardlessPaymentNormalization {
  const fail = (failure: GoCardlessPaymentValidationFailure): GoCardlessPaymentNormalization => ({ snapshot: null, failure });
  if (!/^PM[A-Za-z0-9_-]+$/.test(payment.id)) return fail("invalid_payment_reference");
  if (payment.mandateId !== null && !/^MD[A-Za-z0-9_-]+$/.test(payment.mandateId)) return fail("invalid_mandate_reference");
  let customerReference = payment.customerId;
  if (payment.customerResolution === "conflict") return fail("customer_mandate_mismatch");
  if (payment.mandateId) {
    const linkedMandates = mandates.filter(mandate => mandate.id === payment.mandateId);
    if (linkedMandates.length === 0) return fail("mandate_not_found");
    if (linkedMandates.length !== 1) return fail("mandate_ambiguous");
    const mandateCustomer = linkedMandates[0].customerId;
    if (mandateCustomer && customerReference && mandateCustomer !== customerReference) return fail("customer_mandate_mismatch");
    if (!customerReference) customerReference = mandateCustomer;
  }
  if (!customerReference) return fail("missing_customer_reference");
  if (!/^CU[A-Za-z0-9_-]+$/.test(customerReference)) return fail("invalid_customer_reference");
  if (!GOCardlessTransactionStatuses.has(payment.status)) return fail("invalid_status");
  if (!Number.isSafeInteger(payment.amountMinor) || (payment.amountMinor ?? 0) <= 0) return fail("invalid_amount");
  if (!payment.currency || !/^[A-Z]{3}$/.test(payment.currency)) return fail("invalid_currency");
  return { failure: null, snapshot: {
    account, providerReference: payment.id, customerReference,
    mandateReference: payment.mandateId, subscriptionReference: payment.subscriptionId,
    status: payment.status, amountMinor: payment.amountMinor!, currency: payment.currency,
    chargeDate: payment.chargeDate, createdAt: payment.createdAt ?? null, updatedAt: payment.updatedAt ?? null,
  } };
}

function sourceAmountMinor(value: string | null | undefined): number | null {
  if (!value || !/^\d+(?:\.\d{1,2})?$/.test(value.trim())) return null;
  const [pounds, pence = ""] = value.trim().split(".");
  const result = Number(pounds) * 100 + Number(pence.padEnd(2, "0"));
  return Number.isSafeInteger(result) && result > 0 ? result : null;
}

function sourceFrequency(value: string | null | undefined): GoCardlessMandateOnlyCandidate["frequency"] | null {
  const normalized = value?.trim().toLocaleLowerCase("en-GB").replace(/[ _-]+/g, " ");
  if (["weekly", "every week", "week"].includes(normalized ?? "")) return "weekly";
  if (["monthly", "every month", "month"].includes(normalized ?? "")) return "monthly";
  if (["quarterly", "every quarter", "every 3 months", "quarter"].includes(normalized ?? "")) return "quarterly";
  if (["annually", "annual", "yearly", "every year", "year"].includes(normalized ?? "")) return "annual";
  return null;
}

function sameAccountSite(location: string | null | undefined, account: GoCardlessAccountKey) {
  const value = location?.normalize("NFKC").toLocaleLowerCase("en-GB").replace(/[^a-z]/g, "") ?? "";
  return account === "carlton" ? value.includes("carlton") : value.includes("rotherham");
}

/** Only produce mandate-only candidates when exact retained provider refs and
 * one consistent Club Manager contract row provide schedule terms. A name or
 * email match can never produce a candidate. */
export function buildGoCardlessMandateOnlyCandidates(
  snapshots: Array<{ account: GoCardlessAccountKey; resources: Record<ResourceType, GoCardlessResource[]> }>,
  sourceRows: GoCardlessImportSourceRow[],
  local: GoCardlessLocalReference[],
): GoCardlessMandateOnlyCandidate[] {
  const candidates: GoCardlessMandateOnlyCandidate[] = [];
  for (const snapshot of snapshots) {
    const other = snapshots.find(item => item.account !== snapshot.account);
    for (const mandate of snapshot.resources.mandates.filter(row => row.status === "active" && row.customerId)) {
      if (!/^MD[A-Za-z0-9_-]+$/.test(mandate.id) || !/^CU[A-Za-z0-9_-]+$/.test(mandate.customerId ?? "")) continue;
      const customer = snapshot.resources.customers.filter(row => row.id === mandate.customerId);
      const providerReferenceRows = sourceRows.filter(row => row.providerCustomerReference === mandate.customerId && row.providerMandateReference === mandate.id);
      const linkedCustomer = customer[0];
      const metadataMemberReferences = [...new Set([linkedCustomer?.legacyMemberReference, mandate.legacyMemberReference].filter((value): value is string => Boolean(value?.trim())).map(value => value.trim()))];
      const metadataBranchReferences = [...new Set([linkedCustomer?.legacyBranchReference, mandate.legacyBranchReference].filter((value): value is string => Boolean(value?.trim())).map(value => value.trim()))];
      let source = providerReferenceRows;
      let identityEvidence: GoCardlessMandateOnlyCandidate["identityEvidence"] = "provider_references";
      if (source.length === 0 && metadataMemberReferences.length === 1) {
        const metadataMember = metadataMemberReferences[0];
        const byLegacyReference = sourceRows.filter(row => row.memberId?.trim() === metadataMember);
        const identities = [...new Set(byLegacyReference.flatMap(row => row.customerId ? [row.customerId] : []))];
        const branchesMatch = metadataBranchReferences.length === 1
          ? byLegacyReference.length > 0 && byLegacyReference.every(row => row.branchReference?.trim() === metadataBranchReferences[0])
          : metadataBranchReferences.length === 0 && byLegacyReference.length > 0 && byLegacyReference.every(row => sameAccountSite(row.homeLocation, snapshot.account));
        if (identities.length === 1 && branchesMatch && byLegacyReference.every(row => row.customerId === identities[0])) {
          source = byLegacyReference;
          identityEvidence = "verified_provider_metadata";
        }
      }
      if (customer.length !== 1 || source.length === 0) continue;
      const sourceMemberKeys = [...new Set(source.flatMap(row => row.memberId?.trim() ? [row.memberId.trim().normalize("NFKC").toLocaleLowerCase("en-GB")] : []))];
      if (metadataMemberReferences.length > 0 && (metadataMemberReferences.length !== 1
        || (sourceMemberKeys.length > 0 && (sourceMemberKeys.length !== 1
          || sourceMemberKeys[0] !== metadataMemberReferences[0].normalize("NFKC").toLocaleLowerCase("en-GB"))))) continue;
      if (metadataBranchReferences.length > 0 && (metadataBranchReferences.length !== 1
        || source.some(row => row.branchReference?.trim() !== metadataBranchReferences[0]))) continue;
      if (identityEvidence === "verified_provider_metadata" && (
        metadataMemberReferences.length !== 1
        || source.some(row => row.providerCustomerReference && row.providerCustomerReference !== mandate.customerId)
        || source.some(row => row.providerMandateReference && row.providerMandateReference !== mandate.id)
      )) continue;
      const customerIds = [...new Set(source.flatMap(row => row.customerId ? [row.customerId] : []))];
      const refs = [...new Set(source.flatMap(row => {
        const ref = identityEvidence === "verified_provider_metadata" ? row.memberId : row.legacyReference;
        return ref?.trim() ? [ref.trim()] : [];
      }))];
      const names = [...new Set(source.flatMap(row => row.memberLabel?.trim() ? [row.memberLabel.trim()] : []))];
      const products = [...new Set(source.flatMap(row => row.membershipName?.trim() ? [row.membershipName.trim()] : []))];
      const amounts = [...new Set(source.flatMap(row => row.billingAmount?.trim() ? [row.billingAmount.trim()] : []))];
      const frequencies = [...new Set(source.flatMap(row => row.billingInterval?.trim() ? [row.billingInterval.trim()] : []))];
      const dueDates = [...new Set(source.flatMap(row => row.nextPaymentDate?.trim() ? [row.nextPaymentDate.trim()] : []))];
      if (customerIds.length !== 1 || source.some(row => !row.customerId) || refs.length !== 1 || names.length !== 1 || products.length !== 1
        || amounts.length !== 1 || frequencies.length !== 1 || dueDates.length !== 1
        || source.some(row => row.householdReference?.trim() || row.payerReference?.trim())) continue;
      const amountMinor = sourceAmountMinor(amounts[0]);
      const frequency = sourceFrequency(frequencies[0]);
      const nextDate = /^\d{4}-\d{2}-\d{2}$/.test(dueDates[0]) ? dueDates[0] : "";
      if (!amountMinor || !frequency || !nextDate || !Number.isFinite(Date.parse(`${nextDate}T12:00:00Z`))) continue;
      if (other && (other.resources.customers.some(row => row.id === customer[0].id)
        || other.resources.mandates.some(row => row.id === mandate.id))) continue;
      if (local.some(row => row.accountKey === snapshot.account
        && row.providerCustomerReference === customer[0].id && row.providerMandateReference === mandate.id)) continue;
      candidates.push({ account: snapshot.account, customerReference: customer[0].id, mandateReference: mandate.id,
        importedCustomerId: customerIds[0], legacyReference: refs[0], memberLabel: names[0], membershipName: products[0],
        amountMinor, currency: "GBP", frequency, nextDueAt: `${nextDate}T12:00:00.000Z`, identityEvidence });
    }
  }
  return candidates;
}

/** Compact account/customer grouping. Exact imported provider references are
 * evidence for a manager review; this function never binds billing records. */
export function groupGoCardlessProviderRecords(
  snapshots: Array<{ account: GoCardlessAccountKey; resources: Record<ResourceType, GoCardlessResource[]> }>,
  sourceRows: Array<{ customerId: string | null; memberLabel?: string | null; email?: string | null; memberId?: string | null; membershipNumber?: string | null; membershipRecordId?: string | null; membershipName?: string | null; billingAmount?: string | null; billingInterval?: string | null; nextPaymentDate?: string | null; householdReference?: string | null; payerReference?: string | null; branchReference?: string | null; homeLocation?: string | null; legacyReference: string | null; providerCustomerReference: string | null; providerMandateReference: string | null; evidenceConflict?: boolean; venueEvidenceConflict?: boolean }>,
): GoCardlessProviderGroup[] {
  const groups: GoCardlessProviderGroup[] = [];
  for (const snapshot of snapshots) for (const customer of snapshot.resources.customers) {
    const directRows = sourceRows.filter(row => row.providerCustomerReference === customer.id);
    const directIds = [...new Set(directRows.flatMap(row => row.customerId ? [row.customerId] : []))];
    const directIdentityConflict = directIds.length > 1 || directRows.some(row => row.evidenceConflict || row.venueEvidenceConflict);
    const linkedMandates = snapshot.resources.mandates.filter(row => row.customerId === customer.id);
    const metadataMembers = [...new Set([customer.legacyMemberReference, ...linkedMandates.map(row => row.legacyMemberReference)]
      .filter((value): value is string => Boolean(value?.trim())).map(value => value.trim()))];
    const metadataBranches = [...new Set([customer.legacyBranchReference, ...linkedMandates.map(row => row.legacyBranchReference)]
      .filter((value): value is string => Boolean(value?.trim())).map(value => value.trim()))];
    const identityCandidates: GoCardlessProviderGroup["identityCandidates"] = [];
    let identityReviewState: GoCardlessProviderGroup["identityReviewState"] = "unmatched";
    let identityReviewReason: string | null = null;
    const addCandidate = (rows: typeof sourceRows, evidence: string[], matchBasis: GoCardlessProviderGroup["identityCandidates"][number]["matchBasis"], bulkSafe: boolean) => {
      const candidateIds = [...new Set(rows.flatMap(row => row.customerId ? [row.customerId] : []))];
      const legacyIds = [...new Set(rows.flatMap(row => (row.memberId || row.legacyReference) ? [row.memberId || row.legacyReference!] : []))];
      const names = [...new Set(rows.flatMap(row => row.memberLabel?.trim() ? [row.memberLabel.trim()] : []))];
      const households = rows.some(row => row.householdReference?.trim() || row.payerReference?.trim());
      if (candidateIds.length !== 1 || names.length !== 1 || legacyIds.length > 1 || households) return;
      if (!identityCandidates.some(candidate => candidate.customerId === candidateIds[0])) identityCandidates.push({
        customerId: candidateIds[0], memberLabel: names[0], legacyReference: legacyIds[0] ?? null,
        evidence, matchBasis, bulkSafe, bulkReviewEligible: matchBasis === "corroborated_identity" && !bulkSafe,
        identityGroupKey: createHash("sha256").update([snapshot.account,candidateIds[0],normalisePersonName(names[0]),rows.find(row=>row.email)?.email?.trim().normalize("NFKC").toLocaleLowerCase("en-GB")??""].join("\u0000")).digest("hex"),
      });
    };
    const exactProviderRows = sourceRows.filter(row => row.providerCustomerReference === customer.id);
    if (exactProviderRows.length) addCandidate(exactProviderRows, ["Imported provider customer reference matches exactly"], "imported_provider_references", false);
    if (metadataMembers.length === 1) {
      const reference = metadataMembers[0];
      const rows = sourceRows.filter(row => row.memberId?.trim().normalize("NFKC").toLocaleLowerCase("en-GB") === reference.normalize("NFKC").toLocaleLowerCase("en-GB"));
      const branchSafe = metadataBranches.length === 1
        ? rows.length > 0 && rows.every(row => row.branchReference?.trim() === metadataBranches[0])
        : metadataBranches.length === 0 && rows.length > 0 && rows.every(row => sameAccountSite(row.homeLocation, snapshot.account));
      if (branchSafe) addCandidate(rows, ["Exact provider MemberId", "Venue agrees with account"], "provider_member_metadata", true);
    }
    const emailKey = customer.email?.trim().normalize("NFKC").toLocaleLowerCase("en-GB");
    const nameKey = customer.displayName ? normalisePersonName(customer.displayName) : "";
    if (!emailKey || !nameKey) {
      identityReviewState = "missing_evidence";
      identityReviewReason = !emailKey ? "Provider customer email is unavailable" : "Provider customer name is unavailable";
    } else {
      // Candidate source identity is the distinct Club customer, not the import
      // row. Repeated source rows for one profile are evidence, not extra people.
      const nameEmailRows = sourceRows.filter(row => row.customerId && row.email?.trim().normalize("NFKC").toLocaleLowerCase("en-GB") === emailKey
        && normalisePersonName(row.memberLabel ?? "") === nameKey);
      const localIds = [...new Set(nameEmailRows.flatMap(row => row.customerId ? [row.customerId] : []))];
      const emailOwnerIds = [...new Set(sourceRows.flatMap(row => row.email?.trim().normalize("NFKC").toLocaleLowerCase("en-GB") === emailKey && row.customerId ? [row.customerId] : []))];
      const providerEmailOwners = snapshots.filter(item => item.account === snapshot.account).flatMap(item => item.resources.customers
        .filter(record => record.email?.trim().normalize("NFKC").toLocaleLowerCase("en-GB") === emailKey)
        .map(record => `${item.account}:${record.id}`));
      const venueRows = nameEmailRows.filter(row => row.customerId && sameAccountSite(row.homeLocation, snapshot.account));
      const household = nameEmailRows.some(row => row.householdReference?.trim() || row.payerReference?.trim());
      const sourceConflict = localIds.some(id => sourceRows.some(row => row.customerId === id && row.evidenceConflict));
      const sourceVenueConflict = localIds.some(id => sourceRows.some(row => row.customerId === id && row.venueEvidenceConflict));
      const legacyRefs = [...new Set(nameEmailRows.flatMap(row => row.legacyReference?.trim() ? [row.legacyReference.trim()] : []))];
      // Several provider customer records can be historical identities for
      // one real member. Provider duplicates are safe only when local Club
      // evidence still resolves to exactly one customer; they never create a
      // second local identity or justify merging two R12 customers.
      const duplicateProviderRecords = new Set(providerEmailOwners).size > 1;
      const uniqueLocal = localIds.length === 1 && emailOwnerIds.length === 1 && venueRows.every(row => row.customerId === localIds[0]);
      const nameEmailIdentity = localIds.length === 1 && localIds[0] === venueRows[0]?.customerId;
      if (nameEmailRows.length && (localIds.length !== 1 || emailOwnerIds.length !== 1 || household || legacyRefs.length > 1 || sourceConflict)) {
        identityReviewState = "ambiguous";
        identityReviewReason = household ? "Household or payer evidence requires individual review"
          : localIds.length !== 1 || emailOwnerIds.length !== 1 ? "Email or identity is shared by multiple Club customer profiles"
            : legacyRefs.length > 1 ? "Conflicting legacy customer references require individual review"
                : sourceVenueConflict ? "Imported venue evidence conflicts with the current Club customer profile"
                  : "Imported identity evidence conflicts with the current Club customer profile";
      } else if (nameEmailRows.length && venueRows.length && uniqueLocal && nameEmailIdentity) {
        const rows = venueRows;
        const evidence = ["Provider and Club customer names match", "Provider and Club customer emails match", "Club home venue agrees with provider account",
          ...(duplicateProviderRecords ? ["Email also appears on other provider customer records; review and link this identity group together"] : [])];
        const importedAmounts = [...new Set(rows.map(row => sourceAmountMinor(row.billingAmount)).filter((value): value is number => value !== null))];
        const importedIntervals = [...new Set(rows.map(row => sourceFrequency(row.billingInterval)).filter((value): value is NonNullable<ReturnType<typeof sourceFrequency>> => value !== null))];
        const mandateTerms = linkedMandates.filter(row => row.amountMinor !== null && row.currency === "GBP" && row.frequency && row.frequency !== "other");
        if (importedAmounts.length === 1 && importedIntervals.length === 1
          && mandateTerms.some(row => row.amountMinor === importedAmounts[0] && row.frequency === importedIntervals[0])) {
          evidence.push("Imported recurring amount and interval agree with a provider mandate");
        }
        addCandidate(rows, evidence, "corroborated_identity", false);
        identityReviewState = "candidate";
      } else if (nameEmailRows.length) {
        identityReviewState = "ambiguous";
        identityReviewReason = venueRows.length ? "Venue evidence does not identify one unique Club customer" : "Club home venue does not corroborate this provider account";
      } else if (sourceRows.some(row => row.email?.trim().normalize("NFKC").toLocaleLowerCase("en-GB") === emailKey
        || normalisePersonName(row.memberLabel ?? "") === nameKey)) {
        identityReviewState = "ambiguous";
        identityReviewReason = "Name and email do not identify the same unique Club customer";
      } else {
        identityReviewState = "unmatched";
        identityReviewReason = "No matching Club customer evidence";
      }
    }
    if (directIdentityConflict || identityCandidates.length > 1) {
      identityCandidates.length = 0;
      identityReviewState = "ambiguous";
      identityReviewReason = "Exact imported identifiers conflict; individual review is required";
    }
    const metadataRows = directRows.length === 0 && metadataMembers.length === 1
      ? sourceRows.filter(row => row.memberId?.trim().normalize("NFKC").toLocaleLowerCase("en-GB") === metadataMembers[0].normalize("NFKC").toLocaleLowerCase("en-GB")
        && !row.householdReference?.trim() && !row.payerReference?.trim()
        && (metadataBranches.length === 1 ? row.branchReference?.trim() === metadataBranches[0] : metadataBranches.length === 0 && sameAccountSite(row.homeLocation, snapshot.account)))
      : [];
    const metadataCustomerIds = [...new Set(metadataRows.flatMap(row => row.customerId ? [row.customerId] : []))];
    const rows = directRows.length ? directRows : metadataCustomerIds.length === 1 && metadataRows.every(row => row.customerId === metadataCustomerIds[0]) ? metadataRows : [];
    const metadataMatch = directRows.length === 0 && rows.length > 0;
    const candidateIds = [...new Set(rows.flatMap(row => row.customerId ? [row.customerId] : []))];
    const legacyReferences = [...new Set(rows.flatMap(row => row.legacyReference ? [row.legacyReference] : []))];
    const sourceMemberLabels = [...new Set(rows.flatMap(row => row.memberLabel ? [row.memberLabel] : []))];
    const mandates = snapshot.resources.mandates.filter(row => row.customerId === customer.id).map(mandate => {
      const mandateRows = rows.filter(row => row.providerMandateReference === mandate.id);
      const mandateCustomerIds = [...new Set(mandateRows.flatMap(row => row.customerId ? [row.customerId] : []))];
      const mandateLegacyReferences = [...new Set(mandateRows.flatMap(row => row.legacyReference ? [row.legacyReference] : []))];
      const mandateMemberLabels = [...new Set(mandateRows.flatMap(row => row.memberLabel ? [row.memberLabel] : []))];
      return {
        id: mandate.id, status: mandate.status,
        sourceMatchState: mandateCustomerIds.length > 1 || mandateLegacyReferences.length > 1 ? "conflict" as const
          : mandateRows.length && mandateCustomerIds.length === 1 ? "exact" as const : "none" as const,
        sourceCustomerIds: mandateCustomerIds, sourceLegacyReferences: mandateLegacyReferences, sourceMemberLabels: mandateMemberLabels,
      };
    });
    if (identityCandidates.length) {
      identityReviewState = "candidate";
      identityReviewReason = null;
    }
    const payments = snapshot.resources.payments.filter(row => row.customerId === customer.id);
    const paymentStatusCounts: Record<string, number> = {};
    const totalsByCurrency: Record<string, { paidOutMinor: number; otherStatusMinor: number }> = {};
    for (const payment of payments) {
      paymentStatusCounts[payment.status] = (paymentStatusCounts[payment.status] ?? 0) + 1;
      if (payment.amountMinor === null || !payment.currency) continue;
      const totals = totalsByCurrency[payment.currency] ?? { paidOutMinor: 0, otherStatusMinor: 0 };
      if (payment.status === "paid_out") totals.paidOutMinor += payment.amountMinor;
      else totals.otherStatusMinor += payment.amountMinor;
      totalsByCurrency[payment.currency] = totals;
    }
    groups.push({
      account: snapshot.account, customerReference: customer.id,
      displayName: customer.displayName ?? null, email: customer.email ?? null,
      linkedCustomerId: null,
      sourceCustomerId: candidateIds.length === 1 && legacyReferences.length <= 1 ? candidateIds[0] : null,
      sourceLegacyReferences: legacyReferences,
      sourceMatchState: candidateIds.length > 1 || legacyReferences.length > 1 ? "conflict" : metadataMatch && candidateIds.length === 1 ? "metadata_review" : candidateIds.length === 1 ? "exact" : "none",
      sourceMemberLabels,
      sourceMembershipNames: [...new Set(rows.flatMap(row => row.membershipName ? [row.membershipName] : []))],
      sourceBillingAmounts: [...new Set(rows.flatMap(row => row.billingAmount ? [row.billingAmount] : []))],
      sourceBillingIntervals: [...new Set(rows.flatMap(row => row.billingInterval ? [row.billingInterval] : []))],
      sourceNextPaymentDates: [...new Set(rows.flatMap(row => row.nextPaymentDate ? [row.nextPaymentDate] : []))],
      sourceHouseholdReferences: [...new Set(rows.flatMap(row => row.householdReference ? [row.householdReference] : []))],
      sourcePayerReferences: [...new Set(rows.flatMap(row => row.payerReference ? [row.payerReference] : []))],
      identityCandidates,
      identityReviewState,
      identityReviewReason,
      mandates,
      paymentCount: payments.length, paymentStatusCounts, totalsByCurrency,
    });
  }
  return groups;
}

function normalisePersonName(value: string) {
  return value.normalize("NFKC").toLocaleLowerCase("en-GB").replace(/[^a-z0-9]/g, "");
}

const accountPrefix: Record<GoCardlessAccountKey, string> = { carlton: "GOCARDLESS_CARLTON", rotherham: "GOCARDLESS_ROTHERHAM" };

export function readGoCardlessAccountConfig(account: GoCardlessAccountKey, env: NodeJS.ProcessEnv = process.env): GoCardlessAccountConfig {
  const prefix = accountPrefix[account];
  const token = env[`${prefix}_ACCESS_TOKEN`]?.trim();
  const webhookSecret = env[`${prefix}_WEBHOOK_SECRET`]?.trim();
  const environment = env[`${prefix}_ENVIRONMENT`]?.trim().toLowerCase();
  if (!token || !webhookSecret || !["live", "sandbox"].includes(environment ?? "")) throw new Error(`${account} GoCardless configuration is incomplete`);
  return { account, token, webhookSecret, environment: environment as "live" | "sandbox", baseUrl: environment === "live" ? "https://api.gocardless.com" : "https://api-sandbox.gocardless.com" };
}

type ProviderRecord = Record<string, unknown>;
type ProviderPage = { customers?: ProviderRecord[]; mandates?: ProviderRecord[]; subscriptions?: ProviderRecord[]; payments?: ProviderRecord[]; meta?: { cursors?: { after?: string | null } } };

/** Bounded payment-only page for the scheduled recovery worker. It avoids
 * downloading the complete customer, mandate, subscription and payment ledger
 * on every invocation. */
export async function retrieveGoCardlessPaymentPage(account: GoCardlessAccountKey, input: { after?: string | null; createdAfter: string; limit?: number }, fetcher: typeof fetch = fetch) {
  const config = readGoCardlessAccountConfig(account);
  const query = new URLSearchParams({ limit: String(Math.min(100, Math.max(1, input.limit ?? 25))), "created_at[gte]": input.createdAfter });
  if (input.after) query.set("after", input.after);
  const response = await fetcher(`${config.baseUrl}/payments?${query}`, {
    headers: { Authorization: `Bearer ${config.token}`, Accept: "application/json", "GoCardless-Version": "2015-07-06" },
    cache: "no-store", signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new GoCardlessRequestError("payments retrieval failed", response.status);
  const body = await response.json() as ProviderPage;
  if (!Array.isArray(body.payments)) throw new Error("Invalid GoCardless payments response");
  const records = body.payments.map(row => {
    const links = row.links && typeof row.links === "object" ? row.links as Record<string, unknown> : {};
    return {
      id: recordId(row.id) ?? "", status: typeof row.status === "string" ? row.status : "unknown",
      customerId: linkId(links.customer), mandateId: linkId(links.mandate),
      amountMinor: safeAmount(row.amount), currency: typeof row.currency === "string" ? row.currency.toUpperCase() : null,
      chargeDate: typeof row.charge_date === "string" ? row.charge_date : null,
      createdAt: typeof row.created_at === "string" ? row.created_at : null,
      updatedAt: typeof row.updated_at === "string" ? row.updated_at : null,
    };
  });
  return { records, next: body.meta?.cursors?.after ?? null, hasMore: Boolean(body.meta?.cursors?.after && records.length) };
}
type ResourceType = "customers" | "mandates" | "subscriptions" | "payments";
const resourceTypes: ResourceType[] = ["customers", "mandates", "subscriptions", "payments"];

export class GoCardlessAccountReadError extends Error {
  constructor(
    public readonly account: GoCardlessAccountKey,
    public readonly failures: Array<{ resource: ResourceType; status: number | null; reason: "http" | "invalid_response" | "network" }>,
  ) {
    super("GoCardless account read failed");
  }
}
const recordId = (value: unknown) => typeof value === "string" ? value : null;
const linkId = (value: unknown) => value && typeof value === "object" && "id" in value ? recordId((value as { id?: unknown }).id) : recordId(value);
const safeAmount = (value: unknown) => {
  const amount = typeof value === "number" ? value : typeof value === "string" && /^\d+$/.test(value) ? Number(value) : NaN;
  return Number.isSafeInteger(amount) && amount >= 0 ? amount : null;
};
const metadataKey = (value: string) => value.normalize("NFKC").toLocaleLowerCase("en-GB").replace(/[^a-z0-9]/g, "");
function trustedLegacyMetadata(value: unknown, aliases: string[]): string | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const accepted = new Set(aliases.map(metadataKey));
  const matches = Object.entries(value as Record<string, unknown>)
    .filter(([key, item]) => accepted.has(metadataKey(key)) && typeof item === "string" && item.trim())
    .map(([, item]) => (item as string).trim());
  const distinct = [...new Set(matches)];
  return distinct.length === 1 ? distinct[0] : null;
}
function subscriptionFrequency(resource: ProviderRecord): GoCardlessResource["frequency"] {
  const unit = resource.interval_unit;
  const interval = Number(resource.interval);
  if (!Number.isSafeInteger(interval) || interval < 1) return null;
  if (unit === "weekly" && interval === 1) return "weekly";
  if (unit === "monthly" && interval === 1) return "monthly";
  if (unit === "monthly" && interval === 3) return "quarterly";
  if ((unit === "monthly" && interval === 12) || (unit === "yearly" && interval === 1)) return "annual";
  return "other";
}

async function listResource(config: GoCardlessAccountConfig, resource: ResourceType, fetcher: typeof fetch): Promise<{ records: ProviderRecord[]; metric: GoCardlessReadMetric }> {
  const result: ProviderRecord[] = [];
  const cursors = new Set<string>();
  let cursor: string | undefined;
  let pages = 0;
  let httpStatus = 0;
  for (let page = 0; page < 100; page++) {
    const query = new URLSearchParams({ limit: "500" });
    if (cursor) query.set("after", cursor);
    const response = await fetcher(`${config.baseUrl}/${resource}?${query}`, {
      headers: { Authorization: `Bearer ${config.token}`, Accept: "application/json", "GoCardless-Version": "2015-07-06" },
      cache: "no-store",
      signal: AbortSignal.timeout(15_000),
    });
    httpStatus = response.status;
    pages += 1;
    if (!response.ok) throw new GoCardlessRequestError(`${resource} retrieval failed`, response.status);
    let body: ProviderPage;
    try { body = await response.json() as ProviderPage; }
    catch { throw Object.assign(new Error("Invalid GoCardless list response"), { status: response.status, readFailure: "invalid_response" }); }
    const records = body[resource];
    // GoCardless list endpoints return resource-specific top-level arrays
    // (for example { customers: [...], meta: {...} }), not a generic `data`
    // property. Treat an unexpected successful payload as a failed read;
    // reporting it as an empty account would be misleading and unsafe.
    if (!Array.isArray(records)) throw Object.assign(new Error("Invalid GoCardless list response"), { status: response.status, readFailure: "invalid_response" });
    result.push(...records);
    const next = body.meta?.cursors?.after;
    if (!next || records.length === 0) return { records: result, metric: { httpStatus, pages, records: result.length } };
    if (cursors.has(next)) throw new Error(`GoCardless ${resource} pagination repeated a cursor`);
    cursors.add(next);
    cursor = next;
  }
  throw new Error(`GoCardless ${resource} exceeded the safe pagination limit`);
}

export async function retrieveGoCardlessAccountResources(account: GoCardlessAccountKey, fetcher: typeof fetch = fetch) {
  const config = readGoCardlessAccountConfig(account);
  const pageResults = await Promise.allSettled(resourceTypes.map(resource => listResource(config, resource, fetcher)));
  const failures = pageResults.flatMap((result, index) => result.status === "rejected" ? [{
    resource: resourceTypes[index],
    status: typeof result.reason?.status === "number" ? result.reason.status as number : null,
    reason: result.reason instanceof GoCardlessRequestError ? "http" as const : result.reason?.readFailure === "invalid_response" ? "invalid_response" as const : "network" as const,
  }] : []);
  if (failures.length) throw new GoCardlessAccountReadError(account, failures);
  const pageResultsData = pageResults.map(result => result.status === "fulfilled" ? result.value : null);
  const [customersPage, mandatesPage, subscriptionsPage, paymentsPage] = pageResultsData;
  const customers = customersPage?.records ?? [];
  const mandates = mandatesPage?.records ?? [];
  const subscriptions = subscriptionsPage?.records ?? [];
  const payments = paymentsPage?.records ?? [];
  const normalize = (resource: ProviderRecord, includeCustomerDetails = false): GoCardlessResource => {
    const links = resource.links && typeof resource.links === "object" ? resource.links as Record<string, unknown> : {};
    const givenName = typeof resource.given_name === "string" ? resource.given_name.trim() : "";
    const familyName = typeof resource.family_name === "string" ? resource.family_name.trim() : "";
    const name = typeof resource.name === "string" ? resource.name.trim() : [givenName, familyName].filter(Boolean).join(" ");
    return {
      id: recordId(resource.id) ?? "",
      status: typeof resource.status === "string" ? resource.status : "unknown",
      customerId: linkId(links.customer),
      mandateId: linkId(links.mandate),
      subscriptionId: linkId(links.subscription),
      // Only explicit ClubManager MemberId metadata is eligible for exact
      // identity matching. MembershipNumber, MembershipId and generic legacy
      // labels describe different records and must not be substituted here.
      legacyMemberReference: trustedLegacyMetadata(resource.metadata, ["MemberId", "ClubManagerMemberId", "MemberIdMetadata", "metadata.memberId", "metadata_memberId", "customerMetadata_memberId"]),
      legacyBranchReference: trustedLegacyMetadata(resource.metadata, ["BranchId", "ClubManagerBranchId", "BranchIdMetadata", "metadata.branchId", "metadata_branchId", "customerMetadata_branchId"]),
      amountMinor: safeAmount(resource.amount),
      currency: typeof resource.currency === "string" ? resource.currency.toUpperCase() : null,
      chargeDate: typeof resource.charge_date === "string" ? resource.charge_date : null,
      createdAt: typeof resource.created_at === "string" ? resource.created_at : null,
      updatedAt: typeof resource.updated_at === "string" ? resource.updated_at : null,
      nextDueAt: typeof resource.next_payment_date === "string" ? resource.next_payment_date : null,
      frequency: resource.interval_unit === undefined ? null : subscriptionFrequency(resource),
      ...(includeCustomerDetails ? { displayName: name || null, email: typeof resource.email === "string" ? resource.email.trim() || null : null } : {}),
    };
  };
  const normalizedMandates = mandates.map(resource => normalize(resource));
  const normalizedPayments = payments.map(resource => {
    const payment = normalize(resource);
    if (!payment.mandateId) return { ...payment, customerResolution: payment.customerId ? "direct" as const : "unresolved" as const };
    const linkedMandates = normalizedMandates.filter(mandate => mandate.id === payment.mandateId);
    if (linkedMandates.length !== 1) return { ...payment, customerResolution: "unresolved" as const, customerId: null };
    const mandateCustomerId = linkedMandates[0].customerId;
    if (payment.customerId && mandateCustomerId && payment.customerId !== mandateCustomerId) {
      return { ...payment, customerResolution: "conflict" as const };
    }
    const resolvedCustomerId = payment.customerId ?? mandateCustomerId;
    return { ...payment, customerId: resolvedCustomerId, customerResolution: resolvedCustomerId ? payment.customerId ? "direct" as const : "mandate" as const : "unresolved" as const };
  });
  return {
    account,
    reads: {
      customers: customersPage!.metric,
      mandates: mandatesPage!.metric,
      subscriptions: subscriptionsPage!.metric,
      payments: paymentsPage!.metric,
    },
    resources: {
      customers: customers.map(resource => normalize(resource, true)),
      mandates: normalizedMandates,
      subscriptions: subscriptions.map(resource => normalize(resource)),
      payments: normalizedPayments,
    },
  };
}

export function classifyGoCardlessMatches(
  snapshots: Array<{ account: GoCardlessAccountKey; resources: Record<ResourceType, GoCardlessResource[]> }>,
  local: GoCardlessLocalReference[],
): GoCardlessMatch[] {
  const accountOccurrences = new Map<string, Set<GoCardlessAccountKey>>();
  for (const snapshot of snapshots) for (const type of resourceTypes) for (const item of snapshot.resources[type]) {
    if (!item.id) continue;
    const accounts = accountOccurrences.get(item.id) ?? new Set<GoCardlessAccountKey>();
    accounts.add(snapshot.account);
    accountOccurrences.set(item.id, accounts);
  }
  const rows: GoCardlessMatch[] = [];
  for (const snapshot of snapshots) {
    const resourceMap: Array<[GoCardlessMatch["resourceType"], GoCardlessResource[], (row: GoCardlessLocalReference) => string | null]> = [
      ["customer", snapshot.resources.customers, row => row.providerCustomerReference],
      ["mandate", snapshot.resources.mandates, row => row.providerMandateReference],
      // The R12 provider_subscription_reference stores a GoCardless mandate
      // ID in this integration. It is not a GoCardless subscription resource ID.
      // Existing arrangements store the mandate ID, not the provider's
      // subscription resource ID. Bind the subscription only through its
      // explicit mandate + customer links and the account-scoped local row.
      ["subscription", snapshot.resources.subscriptions, row => row.providerPlanReference ?? null],
    ];
    for (const [resourceType, resources, reference] of resourceMap) for (const resource of resources) {
      const referenceMatches = resourceType === "subscription"
        ? local.filter(row => row.providerPlanReference
          ? row.providerPlanReference === resource.id && row.providerMandateReference === resource.mandateId && row.providerCustomerReference === resource.customerId
          : row.providerMandateReference === resource.mandateId && row.providerCustomerReference === resource.customerId)
        : local.filter(row => reference(row) === resource.id);
      let matches = referenceMatches.filter(row => row.accountKey === snapshot.account);
      const relationshipConflict = resourceType === "mandate"
        ? referenceMatches.some(row => !resource.customerId || row.providerCustomerReference !== resource.customerId)
        : resourceType === "subscription"
          ? !resource.mandateId || !resource.customerId || referenceMatches.some(row => row.providerMandateReference !== resource.mandateId || row.providerCustomerReference !== resource.customerId)
          : false;
      if (resourceType === "mandate" && resource.customerId) matches = matches.filter(row => row.providerCustomerReference === resource.customerId);
      if (resourceType === "subscription" && resource.mandateId && resource.customerId) {
        matches = matches.filter(row => row.providerMandateReference === resource.mandateId && row.providerCustomerReference === resource.customerId);
      }
      const accountCollision = (accountOccurrences.get(resource.id)?.size ?? 0) > 1 || referenceMatches.some(row => row.accountKey !== null && row.accountKey !== snapshot.account);
      const unassignedExact = referenceMatches.length === 1 && referenceMatches[0].accountKey === null && !relationshipConflict && !accountCollision;
      const classification = accountCollision || relationshipConflict || matches.length > 1 || (referenceMatches.length > 0 && matches.length === 0 && !unassignedExact) ? "ambiguous" : matches.length === 1 ? "matched" : unassignedExact ? "needs_account_link" : "unmatched";
      rows.push({ account: snapshot.account, resourceType, providerId: resource.id, status: resource.status, classification, localArrangementIds: referenceMatches.map(row => row.arrangementId), accountCollision, amountMinor: resource.amountMinor, currency: resource.currency, chargeDate: resource.chargeDate, providerCreatedAt: resource.createdAt ?? null });
    }
    for (const resource of snapshot.resources.payments) {
      const referenceMatches = local.filter(row => row.providerPaymentReferences.includes(resource.id));
      const relationshipMatches = local.filter(row => row.providerCustomerReference === resource.customerId
        && row.providerMandateReference === resource.mandateId
        && (!row.providerPlanReference || row.providerPlanReference === resource.subscriptionId));
      const effectiveReferences = referenceMatches.length ? referenceMatches : relationshipMatches;
      const matches = effectiveReferences.filter(row => row.accountKey === snapshot.account);
      const accountCollision = (accountOccurrences.get(resource.id)?.size ?? 0) > 1 || effectiveReferences.some(row => row.accountKey !== null && row.accountKey !== snapshot.account);
      const relationshipConflict = effectiveReferences.some(row => !resource.mandateId || row.providerMandateReference !== resource.mandateId || !resource.customerId || row.providerCustomerReference !== resource.customerId || (row.providerPlanReference && row.providerPlanReference !== resource.subscriptionId));
      const classification = accountCollision || relationshipConflict || matches.length > 1 || (effectiveReferences.length > 0 && matches.length === 0) ? "ambiguous"
        : referenceMatches.length === 1 && matches.length === 1 ? "matched"
          : referenceMatches.length === 0 && matches.length === 1 ? "import_review" : "unmatched";
      rows.push({ account: snapshot.account, resourceType: "payment", providerId: resource.id, status: resource.status, classification, localArrangementIds: effectiveReferences.map(row => row.arrangementId), accountCollision, amountMinor: resource.amountMinor, currency: resource.currency, chargeDate: resource.chargeDate, providerCreatedAt: resource.createdAt ?? null });
    }
  }
  return rows;
}
