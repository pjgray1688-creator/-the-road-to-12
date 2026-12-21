"use server";

import { adminSupabase } from "@/lib/supabase-admin";
import { serverSupabase } from "@/lib/supabase-server";
import { resolveClubOrganisationContext } from "@/lib/club-server-context";
import { readStripeMerchantConfig } from "@/lib/stripe-merchant";
import { prepareStripeFinancialImport, retrieveStripeCustomerDirectory, retrieveStripeDisputeFinancialSnapshot, retrieveStripeFinancialSnapshot, retrieveStripeSubscriptionSnapshot, stripeRef, stripeSubscriptionCoveragePeriod, type StripeSubscriptionAccount } from "@/lib/stripe-subscription-reconciliation";
import { findStripeIdentityCandidates, stripeBulkEligibility, verifyAndSaveStripeApprovalBatch, type StripeCustomerEvidence, type StripeLocalCustomerEvidence } from "@/lib/stripe-customer-matching";

const PAGE_SIZE = 1000;
const maskIdentityEmail = (value: string | null) => {
  if (!value) return null;
  const [local, domain] = value.split("@");
  return local && domain ? `${local.slice(0, 1)}••••@${domain}` : null;
};
async function readAllRows<T>(load: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: unknown }>) {
  const rows: T[] = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const page = await load(from, from + PAGE_SIZE - 1);
    if (page.error) return { rows: [] as T[], error: page.error };
    const data = page.data ?? [];
    rows.push(...data);
    if (data.length < PAGE_SIZE) return { rows, error: null };
  }
}

async function loadStripeIdentityEvidence(organisationId: string) {
  const admin = adminSupabase();
  const [customers, sourceRows, sourceIdentities, reviews, locations, links, allocations] = await Promise.all([
    readAllRows<{ id: string; display_name: string; email: string | null; phone: string | null; preferred_location_id: string | null }>((from, to) => admin.from("club_customers")
      .select("id,display_name,email,phone,preferred_location_id").eq("organisation_id", organisationId).order("id").range(from, to)),
    readAllRows<{ id: string; imported_customer_id: string | null; normalized_values: unknown; raw_values: unknown }>((from, to) => admin.from("club_member_import_rows")
      .select("id,imported_customer_id,normalized_values,raw_values").eq("organisation_id", organisationId).order("id").range(from, to)),
    readAllRows<{ customer_id: string; source_member_reference: string }>((from, to) => admin.from("club_member_import_identities")
      .select("customer_id,source_member_reference").eq("organisation_id", organisationId).eq("source_system", "clubmanager").order("source_member_reference").range(from, to)),
    readAllRows<{ import_row_id: string; home_location_id: string | null; household_reference: string | null; responsible_payer_reference: string | null }>((from, to) => admin.from("club_legacy_membership_review")
      .select("import_row_id,home_location_id,household_reference,responsible_payer_reference").eq("organisation_id", organisationId).order("import_row_id").range(from, to)),
    readAllRows<{ id: string; name: string }>((from, to) => admin.from("club_locations")
      .select("id,name").eq("organisation_id", organisationId).order("id").range(from, to)),
    readAllRows<{ provider_account_key: string; provider_customer_reference: string; customer_id: string }>((from, to) => admin.from("club_provider_customer_identity_links")
      .select("provider_account_key,provider_customer_reference,customer_id").eq("organisation_id", organisationId).eq("provider_type", "stripe").order("provider_account_key").range(from, to)),
    readAllRows<{ provider_account_key: string; provider_customer_reference: string | null; customer_id: string | null }>((from, to) => admin.from("club_provider_financial_transactions")
      .select("provider_account_key,provider_customer_reference,customer_id").eq("organisation_id", organisationId).eq("provider_type", "stripe").not("provider_customer_reference", "is", null).not("customer_id", "is", null).order("provider_account_key").range(from, to)),
  ]);
  const failure = [customers, sourceRows, sourceIdentities, reviews, locations, links, allocations].find(result => result.error);
  if (failure) return { ok: false as const, error: "R12 customer or source evidence could not be read completely. Matching is paused." };
  const names = new Map(locations.rows.map(row => [row.id, row.name]));
  const reviewByImportRow = new Map(reviews.rows.map(row => [row.import_row_id, row]));
  const sourceByCustomer = new Map<string, StripeLocalCustomerEvidence["sourceRows"]>();
  for (const row of sourceRows.rows) {
    if (!row.imported_customer_id) continue;
    const normalized = row.normalized_values && typeof row.normalized_values === "object" ? row.normalized_values as Record<string, unknown> : {};
    const raw = row.raw_values && typeof row.raw_values === "object" ? row.raw_values as Record<string, unknown> : {};
    const review = reviewByImportRow.get(row.id);
    const rawValue = (keys: string[]) => {
      const wanted = new Set(keys.map(key => key.toLowerCase().replace(/[^a-z0-9]/g, "")));
      const values = [...new Set(Object.entries(raw).filter(([key, value]) => wanted.has(key.toLowerCase().replace(/[^a-z0-9]/g, "")) && typeof value === "string" && value.trim()).map(([, value]) => String(value).trim()))];
      return values.length === 1 ? values[0] : null;
    };
    const firstName = typeof normalized.firstName === "string" ? normalized.firstName : "";
    const lastName = typeof normalized.lastName === "string" ? normalized.lastName : "";
    const fullName = typeof normalized.fullName === "string" ? normalized.fullName : [firstName, lastName].filter(Boolean).join(" ") || null;
    const normalizedMemberId = typeof normalized.memberId === "string" ? normalized.memberId : null;
    const explicitMemberId = normalizedMemberId || rawValue(["MemberId", "ClubManagerMemberId", "member_id", "legacy_member_id"]);
    const branchId = [normalized.branchId, normalized.branchID, normalized.branchReference, raw.BranchId, raw.branch_id, raw.branchid, raw.metadata_branchid]
      .find(value => typeof value === "string" && value.trim()) as string | undefined;
    const homeLocation = [normalized.homeLocation, normalized.homeGym, raw.venue, raw.location, raw.site, raw.home_location, raw.home_gym,
      branchId?.trim() === "42925" ? "Carlton" : null]
      .find(value => typeof value === "string" && value.trim()) as string | undefined;
    const refs = sourceByCustomer.get(row.imported_customer_id) ?? [];
    refs.push({ fullName, email: typeof normalized.email === "string" ? normalized.email : rawValue(["Email", "EmailAddress"]),
      explicitMemberId, membershipNumber: typeof normalized.membershipNumber === "string" ? normalized.membershipNumber : rawValue(["MembershipNumber", "MembershipNo"]),
      legacyReference: typeof normalized.legacyReference === "string" ? normalized.legacyReference : null,
      homeLocation: homeLocation ?? (review?.home_location_id ? names.get(review.home_location_id) ?? null : null),
      householdReference: typeof normalized.householdReference === "string" ? normalized.householdReference : review?.household_reference ?? null,
      payerReference: typeof normalized.responsiblePayerReference === "string" ? normalized.responsiblePayerReference : review?.responsible_payer_reference ?? null });
    sourceByCustomer.set(row.imported_customer_id, refs);
  }
  for (const identity of sourceIdentities.rows) {
    const refs = sourceByCustomer.get(identity.customer_id) ?? [];
    if (!refs.some(row => row.legacyReference === identity.source_member_reference)) refs.push({ fullName: null, email: null,
      explicitMemberId: null, membershipNumber: null, legacyReference: identity.source_member_reference,
      homeLocation: null, householdReference: null, payerReference: null });
    sourceByCustomer.set(identity.customer_id, refs);
  }
  const localCustomers: StripeLocalCustomerEvidence[] = customers.rows.map(row => ({ customerId: row.id, displayName: row.display_name,
    email: row.email, phone: row.phone, preferredLocation: row.preferred_location_id ? names.get(row.preferred_location_id) ?? null : null,
    sourceRows: sourceByCustomer.get(row.id) ?? [] }));
  const linked = new Map(links.rows.map(row => [`${row.provider_account_key}:${row.provider_customer_reference}`, row.customer_id]));
  const transactionCustomers = new Map<string, Set<string>>();
  for (const row of allocations.rows) {
    if (!row.provider_customer_reference || !row.customer_id) continue;
    const key = `${row.provider_account_key}:${row.provider_customer_reference}`;
    const values = transactionCustomers.get(key) ?? new Set<string>(); values.add(row.customer_id); transactionCustomers.set(key, values);
  }
  return { ok: true as const, localCustomers, linked, transactionCustomers };
}

export async function readStripeCustomerMatchingAction(organisationId: string) {
  const client = await serverSupabase();
  const { data: { user } } = await client.auth.getUser();
  if (!user) return { ok: false as const, error: "Sign in with an authorised Club management account." };
  const context = await resolveClubOrganisationContext(client, user.id, organisationId);
  if (!context || context.organisation.slug !== "madhouse-gym" || !["owner", "gym_admin"].includes(context.role)) return { ok: false as const, error: "Only Madhouse owners and authorised managers can review Stripe customer matching." };
  const accounts: StripeSubscriptionAccount[] = ["madhouse_franchise", "madhouse_products_services"];
  const [evidence, providerResults, historyRows] = await Promise.all([
    loadStripeIdentityEvidence(organisationId),
    Promise.allSettled(accounts.map(account => retrieveStripeCustomerDirectory(account))),
    readAllRows<{ id: string; provider_account_key: string; provider_customer_reference: string }>((from, to) => adminSupabase().from("club_provider_financial_transactions")
      .select("id,provider_account_key,provider_customer_reference").eq("organisation_id", organisationId).eq("provider_type", "stripe")
      .order("id").range(from, to)),
  ]);
  if (!evidence.ok) return evidence;
  if (historyRows.error) return { ok: false as const, error: "Imported Stripe transaction counts could not be read completely. Matching is paused." };
  const historicalTransactionCounts = new Map<string, number>();
  for (const row of historyRows.rows) {
    const key = `${row.provider_account_key}:${row.provider_customer_reference}`;
    historicalTransactionCounts.set(key, (historicalTransactionCounts.get(key) ?? 0) + 1);
  }
  const accountRows = accounts.map((account, index) => {
    const result = providerResults[index];
    if (result.status === "rejected" || result.value.error || !result.value.customers.complete) return { account, complete: false, error: "Customer records could not be read completely.", customers: [] };
    const customers = result.value.customers.data.map((row): StripeCustomerEvidence => ({ account, providerCustomerReference: row.id,
      name: row.name ?? null, email: row.email ?? null, phone: row.phone ?? null, metadata: row.metadata ?? {} }))
      .filter(row => !evidence.linked.has(`${account}:${row.providerCustomerReference}`))
      .map(row => {
        const candidates = findStripeIdentityCandidates(row, evidence.localCustomers);
        const bulk = stripeBulkEligibility(candidates);
        const allocatedCustomers = evidence.transactionCustomers.get(`${account}:${row.providerCustomerReference}`) ?? new Set<string>();
        const conflict = allocatedCustomers.size > 1 || (allocatedCustomers.size === 1 && !allocatedCustomers.has(candidates[0]?.customerId));
        const confidence = conflict ? "conflict" : bulk.eligible ? "high" : candidates.some(candidate => candidate.ambiguous || candidate.householdPayerReview) ? "manual_review" : candidates.length ? "suggested" : "none";
        return { ...row, historicalTransactionCount: historicalTransactionCounts.get(`${account}:${row.providerCustomerReference}`) ?? 0,
          candidates, bulkEligible: bulk.eligible && !conflict,
          confidence,
          bulkEligibilityReason: conflict ? "Existing transaction allocation conflicts with the selected customer" : bulk.reason };
      });
    return { account, complete: true, error: null, customers };
  });
  return { ok: true as const, checkedAt: new Date().toISOString(), accounts: accountRows,
    profileCount: evidence.localCustomers.length, linkedCustomerCount: evidence.linked.size,
    customerChoices: evidence.localCustomers.map(row => ({ customerId: row.customerId, displayName: row.displayName, email: maskIdentityEmail(row.email),
      sourceIdentifiers: [...new Set(row.sourceRows.flatMap(source => [source.membershipNumber ? `membership number ${source.membershipNumber}` : null,
        source.legacyReference ? `legacy reference ${source.legacyReference}` : null].filter((value): value is string => Boolean(value))))],
      venues: [...new Set(row.sourceRows.flatMap(source => source.homeLocation ? [source.homeLocation] : []))],
      householdReview: row.sourceRows.some(source => Boolean(source.householdReference || source.payerReference)) })),
    note: "MemberId, MembershipNumber and legacy references are kept separate. Suggested matches need an authorised manager decision; household payer cases are flagged for individual review." };
}

type StripeIdentityLinkInput = { organisationId: string; account: StripeSubscriptionAccount; providerCustomerReference: string; customerId: string;
  matchBasis: "provider_member_metadata" | "imported_provider_references" | "corroborated_identity" | "manual_verified"; reason: string };

async function saveStripeCustomerIdentityLink(actorUserId: string, input: StripeIdentityLinkInput) {
  let data: unknown;
  let error: { code?: string | null } | null = null;
  try {
    const response = await adminSupabase().rpc("club_link_verified_stripe_customer", {
      p_actor_user_id: actorUserId, p_organisation_id: input.organisationId, p_account_key: input.account,
      p_provider_customer_reference: input.providerCustomerReference, p_customer_id: input.customerId,
      p_match_basis: input.matchBasis, p_reason: input.reason,
    });
    data = response.data;
    error = response.error;
  } catch {
    console.error("Stripe customer identity link RPC failed", { stage: "identity_link", code: "UNKNOWN" });
    return { ok: false as const, code: "UNKNOWN", error: "The audited identity link could not be saved. Retry after checking the diagnostic code with support." };
  }
  if (error) {
    const code = typeof error.code === "string" && /^[0-9A-Z]{5}$/.test(error.code) ? error.code : "UNKNOWN";
    console.error("Stripe customer identity link RPC failed", { stage: "identity_link", code });
    const safeMessage = code === "23505" ? "An identity or financial allocation conflict already exists. Refresh the reconciliation before reviewing again."
      : code === "42501" ? "The account, manager authorisation or database function permission check failed. Ask an owner to review access."
        : code === "23514" || code === "22023" ? "The selected identity details failed validation. Refresh the evidence and review the selection."
          : "The audited identity link could not be saved. Retry after checking the diagnostic code with support.";
    return { ok: false as const, code, error: safeMessage };
  }
  const outcome = data && typeof data === "object" ? data as { already_linked?: boolean; transactions_associated?: number } : {};
  return { ok: true as const, alreadyLinked: Boolean(outcome.already_linked), transactionsAssociated: Number(outcome.transactions_associated ?? 0) };
}

export async function approveStripeCustomerIdentityAction(input: {
  organisationId: string; account: StripeSubscriptionAccount; providerCustomerReference: string;
  customerId: string; matchBasis: "provider_member_metadata" | "imported_provider_references" | "corroborated_identity" | "manual_verified"; reason: string;
}) {
  const client = await serverSupabase();
  const { data: { user } } = await client.auth.getUser();
  if (!user) return { ok: false as const, error: "Sign in with an authorised Club management account." };
  const context = await resolveClubOrganisationContext(client, user.id, input.organisationId);
  if (!context || context.organisation.slug !== "madhouse-gym" || !["owner", "gym_admin"].includes(context.role)) return { ok: false as const, error: "Only Madhouse owners and authorised managers can approve a Stripe customer match." };
  if (typeof input.reason !== "string") return { ok: false as const, error: "Enter review evidence and a reason (10–500 characters)." };
  const reason = input.reason.trim();
  if (!/^cus_[A-Za-z0-9]+$/.test(input.providerCustomerReference) || !/^[0-9a-f-]{36}$/i.test(input.customerId)
    || reason.length < 10 || reason.length > 500) return { ok: false as const, error: "The customer reference, selected R12 customer or review reason is invalid." };
  try {
    const snapshot = await retrieveStripeCustomerDirectory(input.account);
    if (snapshot.error || !snapshot.customers.complete || snapshot.customers.data.filter(row => row.id === input.providerCustomerReference).length !== 1) {
      return { ok: false as const, error: "The Stripe customer could not be reverified in its account. No identity link was saved." };
    }
    if (input.matchBasis !== "manual_verified") {
      const evidence = await loadStripeIdentityEvidence(input.organisationId);
      if (!evidence.ok) return { ok: false as const, error: evidence.error };
      const row = snapshot.customers.data.find(customer => customer.id === input.providerCustomerReference)!;
      const candidates = findStripeIdentityCandidates({ account: input.account, providerCustomerReference: row.id,
        name: row.name ?? null, email: row.email ?? null, phone: row.phone ?? null, metadata: row.metadata ?? {} }, evidence.localCustomers);
      if (!candidates.some(candidate => candidate.customerId === input.customerId && candidate.matchBasis === input.matchBasis)) {
        return { ok: false as const, error: "The selected customer is no longer supported by the current identity evidence. Refresh and review again." };
      }
    }
  } catch { return { ok: false as const, error: "The Stripe account could not be reverified. No identity link was saved." }; }
  return saveStripeCustomerIdentityLink(user.id, { ...input, reason });
}

const STRIPE_BULK_APPROVAL_LIMIT = 25;
export async function approveStripeCustomerIdentityBatchAction(input: {
  organisationId: string;
  approvals: Array<{ account: StripeSubscriptionAccount; providerCustomerReference: string; customerId: string }>;
  reason: string;
}) {
  const batch = input.approvals;
  if (!Array.isArray(batch) || batch.length < 1 || batch.length > STRIPE_BULK_APPROVAL_LIMIT
    || batch.some(row => !row || !["madhouse_franchise", "madhouse_products_services"].includes(row.account)
      || typeof row.providerCustomerReference !== "string" || !/^cus_[A-Za-z0-9]+$/.test(row.providerCustomerReference)
      || typeof row.customerId !== "string" || !/^[0-9a-f-]{36}$/i.test(row.customerId))
    || new Set(batch.map(row => `${row.account}:${row.providerCustomerReference}`)).size !== batch.length) {
    return { ok: false as const, error: `Choose between 1 and ${STRIPE_BULK_APPROVAL_LIMIT} unique Stripe customers per batch.`, results: [] as Array<{ account: StripeSubscriptionAccount; providerCustomerReference: string; ok: boolean; error?: string; code?: string }> };
  }
  const client = await serverSupabase();
  const { data: { user } } = await client.auth.getUser();
  if (!user) return { ok: false as const, error: "Sign in with an authorised Club management account.", results: [] as Array<{ account: StripeSubscriptionAccount; providerCustomerReference: string; ok: boolean; error?: string; code?: string }> };
  const context = await resolveClubOrganisationContext(client, user.id, input.organisationId);
  if (!context || context.organisation.slug !== "madhouse-gym" || !["owner", "gym_admin"].includes(context.role)) {
    return { ok: false as const, error: "Only Madhouse owners and authorised managers can approve Stripe customer matches.", results: [] as Array<{ account: StripeSubscriptionAccount; providerCustomerReference: string; ok: boolean; error?: string; code?: string }> };
  }
  if (typeof input.reason !== "string") return { ok: false as const, error: "Enter review evidence and a reason (10–500 characters).", results: [] as Array<{ account: StripeSubscriptionAccount; providerCustomerReference: string; ok: boolean; error?: string; code?: string }> };
  const reason = input.reason.trim();
  if (reason.length < 10 || reason.length > 500) return { ok: false as const, error: "Enter review evidence and a reason (10–500 characters).", results: [] as Array<{ account: StripeSubscriptionAccount; providerCustomerReference: string; ok: boolean; error?: string; code?: string }> };
  const evidence = await loadStripeIdentityEvidence(input.organisationId);
  if (!evidence.ok) return { ok: false as const, error: evidence.error, results: [] as Array<{ account: StripeSubscriptionAccount; providerCustomerReference: string; ok: boolean; error?: string; code?: string }> };
  const accounts = [...new Set(batch.map(row => row.account))];
  const directories = new Map<StripeSubscriptionAccount, Awaited<ReturnType<typeof retrieveStripeCustomerDirectory>>>();
  for (const account of accounts) {
    try {
      directories.set(account, await retrieveStripeCustomerDirectory(account));
    } catch {
      directories.set(account, { account, customers: { data: [], pages: 0, complete: false }, error: { resource: "customers", reason: "network" } });
    }
  }
  const providerCustomers = new Map<StripeSubscriptionAccount, StripeCustomerEvidence[]>();
  for (const account of accounts) {
    const directory = directories.get(account);
    providerCustomers.set(account, !directory || directory.error || !directory.customers.complete ? []
      : directory.customers.data.map(row => ({ account, providerCustomerReference: row.id, name: row.name ?? null,
        email: row.email ?? null, phone: row.phone ?? null, metadata: row.metadata ?? {} })));
  }
  const results = await verifyAndSaveStripeApprovalBatch(batch, providerCustomers, evidence.localCustomers, evidence.transactionCustomers,
    async (approval, matchBasis) => {
      try {
        const saved = await saveStripeCustomerIdentityLink(user.id, { organisationId: input.organisationId, account: approval.account,
          providerCustomerReference: approval.providerCustomerReference, customerId: approval.customerId, matchBasis, reason });
        return { ok: saved.ok, ...(!saved.ok ? { error: saved.error, code: "code" in saved ? saved.code : undefined } : {}) };
      } catch { return { ok: false, error: "Identity link could not be saved; retry after checking the diagnostic code with support." }; }
    });
  return { ok: true as const, results };
}

export async function readStripeMembershipReconciliationAction(organisationId: string) {
  const client = await serverSupabase();
  const { data: { user } } = await client.auth.getUser();
  if (!user) return { ok: false as const, error: "Sign in with an authorised Club management account." };
  const context = await resolveClubOrganisationContext(client, user.id, organisationId);
  if (!context || context.organisation.slug !== "madhouse-gym" || !["owner", "gym_admin"].includes(context.role)) {
    return { ok: false as const, error: "Only Madhouse owners and authorised managers can view this reconciliation." };
  }
  let snapshot;
  let accountId: string;
  try {
    const config = readStripeMerchantConfig("madhouse_franchise");
    accountId = config.accountId;
    snapshot = await retrieveStripeSubscriptionSnapshot("madhouse_franchise");
  } catch {
    return { ok: false as const, error: "The Franchise Stripe account could not be verified or read. No R12 records were changed." };
  }

  const admin = adminSupabase();
  const { data: arrangements, error } = await admin.from("club_membership_billing_arrangements")
    .select("id,membership_id,customer_id,provider_customer_reference,provider_subscription_reference,state,provider_authority_state,amount_minor,currency,next_due_at,coverage_paid_through_at")
    .eq("organisation_id", organisationId).eq("provider_type", "stripe");
  if (error) {
    const code = typeof error.code === "string" && /^[0-9A-Z]{5}$/.test(error.code) ? error.code : "UNKNOWN";
    console.error("Stripe membership reconciliation local billing read failed", { stage: "arrangements", code });
    return { ok: false as const, error: "R12 billing references could not be read. Provider records were retrieved, but matching is paused.", provider: snapshotSummary(snapshot, accountId) };
  }
  const local = arrangements ?? [];
  const subscriptions = snapshot.subscriptions.data.map(row => {
    const customerId = stripeRef(row.customer);
    const exact = local.filter(item => item.provider_subscription_reference === row.id
      && item.provider_customer_reference === customerId);
    const period = stripeSubscriptionCoveragePeriod(row);
    return {
      id: row.id,
      customerReference: customerId,
      status: row.status,
      currentPeriodStart: period.start,
      currentPeriodEnd: period.end,
      cancelAtPeriodEnd: Boolean(row.cancel_at_period_end),
      canceledAt: row.canceled_at ? new Date(row.canceled_at * 1000).toISOString() : null,
      latestInvoiceReference: stripeRef(row.latest_invoice),
      items: (row.items?.data ?? []).map(item => ({
        priceReference: item.price?.id ?? null,
        amountMinor: item.price?.unit_amount ?? null,
        currency: item.price?.currency?.toUpperCase() ?? null,
        interval: item.price?.recurring?.interval ?? null,
        intervalCount: item.price?.recurring?.interval_count ?? null,
        quantity: item.quantity ?? 1,
      })),
      localMatchCount: exact.length,
      localMatchState: exact.length === 1 ? "matched" : exact.length > 1 ? "ambiguous" : "unmatched",
      localArrangementId: exact.length === 1 ? exact[0].id : null,
      localPaidThroughAt: exact.length === 1 ? exact[0].coverage_paid_through_at : null,
    };
  });
  const invoices = snapshot.invoices.data.map(row => ({
    id: row.id, customerReference: stripeRef(row.customer), subscriptionReference: stripeRef(row.subscription),
    status: row.status, paid: row.paid === true, amountDueMinor: row.amount_due ?? null,
    amountPaidMinor: row.amount_paid ?? null, amountRemainingMinor: row.amount_remaining ?? null,
    currency: row.currency?.toUpperCase() ?? null, billingReason: row.billing_reason ?? null,
    periodStart: row.period_start ? new Date(row.period_start * 1000).toISOString() : null,
    periodEnd: row.period_end ? new Date(row.period_end * 1000).toISOString() : null,
    paidAt: row.status_transitions?.paid_at ? new Date(row.status_transitions.paid_at * 1000).toISOString() : null,
  }));
  const paymentIntents = snapshot.paymentIntents.data.map(row => ({
    id: row.id, customerReference: stripeRef(row.customer), invoiceReference: stripeRef(row.invoice),
    status: row.status, amountMinor: row.amount ?? null, amountReceivedMinor: row.amount_received ?? null,
    currency: row.currency?.toUpperCase() ?? null, createdAt: row.created ? new Date(row.created * 1000).toISOString() : null,
  }));
  return {
    ok: true as const,
    checkedAt: new Date().toISOString(),
    account: { entity: "madhouse_franchise" as const, id: accountId },
    reads: snapshotReadEvidence(snapshot),
    localArrangementCount: local.length,
    subscriptions,
    invoices,
    paymentIntents,
    changesMade: false as const,
  };
}

/** Import account-scoped Stripe financial evidence into R12's existing
 * provider ledger. Provider calls are GET-only; writes are audited local RPCs. */
export async function importStripeFinancialHistoryAction(input: { organisationId: string; reason: string; retryReferences?: Array<{ account: StripeSubscriptionAccount; reference: string }> }) {
  if (input.retryReferences !== undefined && (!Array.isArray(input.retryReferences) || input.retryReferences.length > 1000
    || input.retryReferences.some(row => !row || !["madhouse_franchise", "madhouse_products_services"].includes(row.account)
      || !/^(ch|pi|re|dp|du)_[A-Za-z0-9]+$/.test(row.reference)))) {
    return { ok: false as const, error: "The targeted retry selection is invalid or exceeds 1,000 events." };
  }
  const client = await serverSupabase();
  const { data: { user } } = await client.auth.getUser();
  if (!user) return { ok: false as const, error: "Sign in with an authorised Club management account." };
  const context = await resolveClubOrganisationContext(client, user.id, input.organisationId);
  if (!context || context.organisation.slug !== "madhouse-gym" || !["owner", "gym_admin"].includes(context.role)) {
    return { ok: false as const, error: "Only Madhouse owners and authorised managers can import Stripe history." };
  }
  if (typeof input.reason !== "string") return { ok: false as const, error: "Enter the reconciliation evidence and reason (10–500 characters)." };
  const reason = input.reason.trim();
  if (reason.length < 10 || reason.length > 500) return { ok: false as const, error: "Enter the reconciliation evidence and reason (10–500 characters)." };
  const accounts: StripeSubscriptionAccount[] = ["madhouse_franchise", "madhouse_products_services"];
  const targeted = input.retryReferences !== undefined;
  const retryByAccount = new Map(accounts.map(account => [account, input.retryReferences?.filter(row => row.account === account) ?? []]));
  const disputeOnlyRetry = targeted && input.retryReferences!.length > 0
    && input.retryReferences!.every(row => /^d[pu]_/.test(row.reference));
  const snapshots = await Promise.allSettled(accounts.map(async account => {
    const refs = retryByAccount.get(account) ?? [];
    if (disputeOnlyRetry) {
      const snapshots = await Promise.all(refs.map(row => retrieveStripeDisputeFinancialSnapshot(account, row.reference)));
      return snapshots;
    }
    return [await retrieveStripeFinancialSnapshot(account)];
  }));
  const admin = adminSupabase();
  const results: Array<{ account: StripeSubscriptionAccount; records: number; inserted: number; updated: number; unchanged: number; linked: number; unallocated: number; deduplicated: number; failed: number; coverageAllocated?: number; coverageNeedsReview?: number; coverageReviews?: Array<{ reference: string; reason: string; candidateMembershipIds: string[] }>; error?: string; failedRecords?: Array<{ reference: string; code: string; message: string }> }> = [];
  for (const [index, account] of accounts.entries()) {
    const snapshotResult = snapshots[index];
    if (snapshotResult.status !== "fulfilled") {
      results.push({ account, records: 0, inserted: 0, updated: 0, unchanged: 0, linked: 0, unallocated: 0, deduplicated: 0, failed: 0, error: "provider_read_failed" });
      continue;
    }
    const snapshotParts = snapshotResult.value;
    if (snapshotParts.length === 0) {
      results.push({ account, records: 0, inserted: 0, updated: 0, unchanged: 0, linked: 0, unallocated: 0, deduplicated: 0, failed: 0 });
      continue;
    }
    const snapshot = snapshotParts[0];
    const completeness = snapshotParts.every(part => [part.customers, part.paymentIntents, part.charges, part.refunds,
      part.disputes, part.balanceTransactions, part.payouts].every(resource => resource.complete));
    if (snapshot.error || !completeness) {
      results.push({ account, records: 0, inserted: 0, updated: 0, unchanged: 0, linked: 0, unallocated: 0, deduplicated: 0, failed: 0,
        error: snapshot.error ? `${snapshot.error.resource}_${snapshot.error.reason}${snapshot.error.missingPermission ? `_requires_${snapshot.error.missingPermission}` : ""}` : "provider_read_incomplete" });
      continue;
    }
    const allRows = snapshotParts.flatMap(part => prepareStripeFinancialImport(part));
    const retryReferences = input.retryReferences ? new Set(input.retryReferences.filter(row => row.account === account).map(row => row.reference)) : null;
    const rows = retryReferences ? allRows.filter(row => retryReferences.has(row.provider_transaction_reference)) : allRows;
    let inserted = 0, updated = 0, unchanged = 0, linked = 0, unallocated = 0, deduplicated = 0, failed = 0;
    let coverageAllocated = 0, coverageNeedsReview = 0;
    const coverageReviews: Array<{ reference: string; reason: string; candidateMembershipIds: string[] }> = [];
    const failedRecords: Array<{ reference: string; code: string; message: string }> = [];
    const batches = Array.from({ length: Math.ceil(rows.length / 100) }, (_, batchIndex) => rows.slice(batchIndex * 100, (batchIndex + 1) * 100));
    for (const batch of batches) {
      const { data, error } = await admin.rpc("club_import_stripe_financial_batch", {
        p_actor_user_id: user.id, p_organisation_id: input.organisationId, p_account_key: account,
        p_transactions: batch, p_reason: reason,
      });
      if (error || !data || typeof data !== "object") {
        // A batch error can be caused by one malformed/conflicting row. Retry
        // each event through the same audited, idempotent RPC to isolate it.
        for (const row of batch) {
          const single = await admin.rpc("club_import_stripe_financial_batch", {
            p_actor_user_id: user.id, p_organisation_id: input.organisationId, p_account_key: account,
            p_transactions: [row], p_reason: reason,
          });
          if (single.error || !single.data || typeof single.data !== "object") {
            failed += 1;
            const code = typeof single.error?.code === "string" && /^[0-9A-Z]{5}$/.test(single.error.code) ? single.error.code : "UNKNOWN";
            const messages: Record<string, string> = {
              "22023": "Event fields failed trusted ledger validation.",
              "23505": "An event or customer allocation conflicts with an existing record.",
              "23514": "The event failed a financial ledger integrity constraint.",
              "42501": "The import permission or actor authorisation check failed.",
            };
            failedRecords.push({ reference: String(row.provider_transaction_reference ?? "unknown"), code,
              message: messages[code] ?? "No safe database detail was returned. Retry after checking service diagnostics." });
            continue;
          }
          const one = single.data as { inserted?: number; updated?: number; unchanged?: number; linked?: number; unallocated?: number; deduplicated?: number };
          inserted += Number(one.inserted ?? 0); updated += Number(one.updated ?? 0); unchanged += Number(one.unchanged ?? 0);
          linked += Number(one.linked ?? 0); unallocated += Number(one.unallocated ?? 0); deduplicated += Number(one.deduplicated ?? 0);
        }
        continue;
      }
      const outcome = data as { inserted?: number; updated?: number; unchanged?: number; linked?: number; unallocated?: number; deduplicated?: number };
      inserted += Number(outcome.inserted ?? 0); updated += Number(outcome.updated ?? 0); unchanged += Number(outcome.unchanged ?? 0);
      linked += Number(outcome.linked ?? 0); unallocated += Number(outcome.unallocated ?? 0);
      deduplicated += Number(outcome.deduplicated ?? 0);
    }
    for (const row of rows) {
      const period = row.membership_coverage_evidence;
      if (!period) continue;
      const { data: importedPayment, error: paymentLookupError } = await admin.from("club_provider_financial_transactions")
        .select("id").eq("organisation_id", input.organisationId).eq("provider_type", "stripe")
        .eq("provider_account_key", account).eq("provider_transaction_reference", row.provider_transaction_reference).maybeSingle();
      if (paymentLookupError || !importedPayment?.id) {
        coverageNeedsReview += 1;
        coverageReviews.push({ reference: row.provider_transaction_reference, reason: "payment_not_found_in_imported_ledger", candidateMembershipIds: [] });
        continue;
      }
      const { data: allocation, error: allocationError } = await admin.rpc("club_allocate_verified_legacy_membership_payment", {
        p_actor_user_id: user.id, p_organisation_id: input.organisationId,
        p_provider_transaction_id: importedPayment.id, p_membership_id: null,
        p_coverage_start_at: period.coverage_start_at, p_coverage_end_at: period.coverage_end_at,
        p_provider_evidence: { provider_transaction_reference: row.provider_transaction_reference,
          provider_customer_reference: row.provider_customer_reference, invoice_reference: period.invoice_reference,
          subscription_reference: period.subscription_reference, billing_reason: period.billing_reason,
          amount_minor: String(period.amount_minor), currency: period.currency },
        p_reason: reason,
      });
      if (allocationError) {
        coverageNeedsReview += 1;
        coverageReviews.push({ reference: row.provider_transaction_reference, reason: allocationError.code ?? "allocation_rejected", candidateMembershipIds: [] });
      } else if ((allocation as { allocated?: boolean } | null)?.allocated) coverageAllocated += 1;
      else {
        coverageNeedsReview += 1;
        const result = allocation as { reason?: string; candidate_membership_ids?: unknown } | null;
        coverageReviews.push({ reference: row.provider_transaction_reference, reason: result?.reason ?? "allocation_not_completed",
          candidateMembershipIds: Array.isArray(result?.candidate_membership_ids) ? result.candidate_membership_ids.filter((id): id is string => typeof id === "string") : [] });
      }
    }
    results.push({ account, records: rows.length, inserted, updated, unchanged, linked, unallocated, deduplicated, failed,
      coverageAllocated, coverageNeedsReview, ...(coverageReviews.length ? { coverageReviews } : {}), ...(failedRecords.length ? { failedRecords } : {}) });
  }
  return { ok: true as const, accounts: results, changesMade: results.some(row => row.inserted + row.updated > 0) };
}

function snapshotSummary(snapshot: Awaited<ReturnType<typeof retrieveStripeSubscriptionSnapshot>>, accountId: string) {
  return { account: { entity: "madhouse_franchise" as const, id: accountId }, reads: snapshotReadEvidence(snapshot) };
}

function snapshotReadEvidence(snapshot: Awaited<ReturnType<typeof retrieveStripeSubscriptionSnapshot>>) {
  const evidence = (value: { data: unknown[]; pages: number; complete: boolean }) => ({ records: value.data.length, pages: value.pages, complete: value.complete });
  return {
    customers: evidence(snapshot.customers), subscriptions: evidence(snapshot.subscriptions),
    invoices: evidence(snapshot.invoices), paymentIntents: evidence(snapshot.paymentIntents),
    error: snapshot.error,
    complete: snapshot.customers.complete && snapshot.subscriptions.complete && snapshot.invoices.complete && snapshot.paymentIntents.complete,
  };
}
