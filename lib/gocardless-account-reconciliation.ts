import { GoCardlessRequestError } from "./gocardless-join-provider";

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
export type GoCardlessResource = { id: string; status: string; customerId: string | null; mandateId: string | null; subscriptionId: string | null; amountMinor: number | null; currency: string | null; chargeDate: string | null; createdAt?: string | null; updatedAt?: string | null; nextDueAt?: string | null; frequency?: "weekly" | "monthly" | "quarterly" | "annual" | "other" | null; displayName?: string | null; email?: string | null };
export type GoCardlessReadMetric = { httpStatus: number; pages: number; records: number };
export type GoCardlessMatch = { account: GoCardlessAccountKey; resourceType: "customer" | "mandate" | "subscription" | "payment"; providerId: string; status: string; classification: "matched" | "unmatched" | "ambiguous" | "needs_account_link" | "import_review"; localArrangementIds: string[]; accountCollision: boolean; amountMinor: number | null; currency: string | null; chargeDate: string | null; providerCreatedAt: string | null };
export type GoCardlessProviderGroup = {
  account: GoCardlessAccountKey; customerReference: string; displayName: string | null; email: string | null;
  sourceCustomerId: string | null; sourceLegacyReferences: string[]; sourceMatchState: "exact" | "conflict" | "none";
  sourceMemberLabels: string[]; sourceMembershipNames: string[]; sourceBillingAmounts: string[]; sourceBillingIntervals: string[]; sourceNextPaymentDates: string[];
  sourceHouseholdReferences: string[]; sourcePayerReferences: string[];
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
};

export type GoCardlessImportSourceRow = {
  customerId: string | null; memberLabel?: string | null; membershipName?: string | null;
  billingAmount?: string | null; billingInterval?: string | null; nextPaymentDate?: string | null;
  householdReference?: string | null; payerReference?: string | null;
  legacyReference: string | null; providerCustomerReference: string | null; providerMandateReference: string | null;
};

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

export const GOCardlessTransactionStatuses = new Set([
  "created", "pending_customer_approval", "pending_submission", "submitted", "confirmed", "paid_out",
  "failed", "cancelled", "charged_back", "refunded", "partially_refunded", "late_failure_settled",
  "customer_approval_denied", "resubmission_requested", "retry_scheduled",
]);

export function normalizeGoCardlessPaymentSnapshot(
  account: GoCardlessAccountKey,
  payment: GoCardlessResource,
): GoCardlessFinancialSnapshot | null {
  if (!/^PM[A-Za-z0-9_-]+$/.test(payment.id) || !payment.customerId
    || !/^CU[A-Za-z0-9_-]+$/.test(payment.customerId)
    || (payment.mandateId !== null && !/^MD[A-Za-z0-9_-]+$/.test(payment.mandateId))
    || !GOCardlessTransactionStatuses.has(payment.status)
    || !Number.isSafeInteger(payment.amountMinor) || (payment.amountMinor ?? 0) <= 0
    || !payment.currency || !/^[A-Z]{3}$/.test(payment.currency)) return null;
  return {
    account, providerReference: payment.id, customerReference: payment.customerId,
    mandateReference: payment.mandateId, subscriptionReference: payment.subscriptionId,
    status: payment.status, amountMinor: payment.amountMinor!, currency: payment.currency,
    chargeDate: payment.chargeDate, createdAt: payment.createdAt ?? null, updatedAt: payment.updatedAt ?? null,
  };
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
      const customer = snapshot.resources.customers.filter(row => row.id === mandate.customerId);
      const source = sourceRows.filter(row => row.providerCustomerReference === mandate.customerId && row.providerMandateReference === mandate.id);
      if (customer.length !== 1 || source.length === 0) continue;
      const customerIds = [...new Set(source.flatMap(row => row.customerId ? [row.customerId] : []))];
      const refs = [...new Set(source.flatMap(row => row.legacyReference?.trim() ? [row.legacyReference.trim()] : []))];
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
        amountMinor, currency: "GBP", frequency, nextDueAt: `${nextDate}T12:00:00.000Z` });
    }
  }
  return candidates;
}

/** Compact account/customer grouping. Exact imported provider references are
 * evidence for a manager review; this function never binds billing records. */
export function groupGoCardlessProviderRecords(
  snapshots: Array<{ account: GoCardlessAccountKey; resources: Record<ResourceType, GoCardlessResource[]> }>,
  sourceRows: Array<{ customerId: string | null; memberLabel?: string | null; membershipName?: string | null; billingAmount?: string | null; billingInterval?: string | null; nextPaymentDate?: string | null; householdReference?: string | null; payerReference?: string | null; legacyReference: string | null; providerCustomerReference: string | null; providerMandateReference: string | null }>,
): GoCardlessProviderGroup[] {
  const groups: GoCardlessProviderGroup[] = [];
  for (const snapshot of snapshots) for (const customer of snapshot.resources.customers) {
    const rows = sourceRows.filter(row => row.providerCustomerReference === customer.id);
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
      sourceCustomerId: candidateIds.length === 1 && legacyReferences.length <= 1 ? candidateIds[0] : null,
      sourceLegacyReferences: legacyReferences,
      sourceMatchState: candidateIds.length > 1 || legacyReferences.length > 1 ? "conflict" : candidateIds.length === 1 ? "exact" : "none",
      sourceMemberLabels,
      sourceMembershipNames: [...new Set(rows.flatMap(row => row.membershipName ? [row.membershipName] : []))],
      sourceBillingAmounts: [...new Set(rows.flatMap(row => row.billingAmount ? [row.billingAmount] : []))],
      sourceBillingIntervals: [...new Set(rows.flatMap(row => row.billingInterval ? [row.billingInterval] : []))],
      sourceNextPaymentDates: [...new Set(rows.flatMap(row => row.nextPaymentDate ? [row.nextPaymentDate] : []))],
      sourceHouseholdReferences: [...new Set(rows.flatMap(row => row.householdReference ? [row.householdReference] : []))],
      sourcePayerReferences: [...new Set(rows.flatMap(row => row.payerReference ? [row.payerReference] : []))],
      mandates,
      paymentCount: payments.length, paymentStatusCounts, totalsByCurrency,
    });
  }
  return groups;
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
const safeAmount = (value: unknown) => typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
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
      mandates: mandates.map(resource => normalize(resource)),
      subscriptions: subscriptions.map(resource => normalize(resource)),
      payments: payments.map(resource => normalize(resource)),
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
