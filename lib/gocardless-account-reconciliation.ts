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
export type GoCardlessResource = { id: string; status: string; customerId: string | null; mandateId: string | null; subscriptionId: string | null; amountMinor: number | null; currency: string | null; chargeDate: string | null; createdAt?: string | null; nextDueAt?: string | null; frequency?: "weekly" | "monthly" | "quarterly" | "annual" | "other" | null };
export type GoCardlessReadMetric = { httpStatus: number; pages: number; records: number };
export type GoCardlessMatch = { account: GoCardlessAccountKey; resourceType: "customer" | "mandate" | "subscription" | "payment"; providerId: string; status: string; classification: "matched" | "unmatched" | "ambiguous" | "needs_account_link" | "import_review"; localArrangementIds: string[]; accountCollision: boolean; amountMinor: number | null; currency: string | null; chargeDate: string | null; providerCreatedAt: string | null };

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
  const normalize = (resource: ProviderRecord): GoCardlessResource => {
    const links = resource.links && typeof resource.links === "object" ? resource.links as Record<string, unknown> : {};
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
      nextDueAt: typeof resource.next_payment_date === "string" ? resource.next_payment_date : null,
      frequency: resource.interval_unit === undefined ? null : subscriptionFrequency(resource),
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
      customers: customers.map(normalize),
      mandates: mandates.map(normalize),
      subscriptions: subscriptions.map(normalize),
      payments: payments.map(normalize),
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
