"use server";

import { adminSupabase } from "@/lib/supabase-admin";
import { serverSupabase } from "@/lib/supabase-server";
import { resolveClubOrganisationContext } from "@/lib/club-server-context";
import { buildGoCardlessMandateOnlyCandidates, classifyGoCardlessMatches, groupGoCardlessProviderRecords, GoCardlessAccountReadError, normalizeGoCardlessImportSourceRow, prepareGoCardlessFinancialImport, readGoCardlessAccountConfig, resolveGoCardlessImportCustomerIdentity, retrieveGoCardlessAccountResources, type GoCardlessAccountKey, type GoCardlessImportSourceRow, type GoCardlessLocalReference } from "@/lib/gocardless-account-reconciliation";

type AccountStatus = { account: GoCardlessAccountKey; configured: boolean; resources?: { customers: number; mandates: number; subscriptions: number; payments: number }; reads?: Awaited<ReturnType<typeof retrieveGoCardlessAccountResources>>["reads"]; error?: string };
type CompleteIdentityEvidence = {
  customers: Array<{ id: string; user_id: string | null; display_name: string | null; first_name: string | null; last_name: string | null; email: string | null; preferred_location_id: string | null }>;
  sourceRows: GoCardlessImportSourceRow[];
  customerCount: number;
  sourceRowCount: number;
  error: string | null;
};

async function readAllPages<T>(readPage: (from: number, to: number) => Promise<{ data: T[] | null; error: { code?: string } | null; count: number | null }>): Promise<{ rows: T[]; count: number; error: { code?: string } | null }> {
  const pageSize = 500;
  const rows: T[] = [];
  let expectedCount: number | null = null;
  for (let from = 0; from < 25000; from += pageSize) {
    const page = await readPage(from, from + pageSize - 1);
    if (page.error) return { rows: [], count: expectedCount ?? 0, error: page.error };
    if (expectedCount === null) expectedCount = page.count;
    if (expectedCount === null || page.data === null) return { rows: [], count: 0, error: { code: "INCOMPLETE_PAGE_READ" } };
    rows.push(...page.data);
    if (rows.length >= expectedCount) break;
    if (page.data.length === 0) return { rows: [], count: expectedCount, error: { code: "INCOMPLETE_PAGE_READ" } };
  }
  const count = expectedCount ?? 0;
  if (rows.length !== count) return { rows: [], count, error: { code: "INCOMPLETE_PAGE_READ" } };
  return { rows, count, error: null };
}

/** The same complete evidence loader is used by preview and every approval
 * recheck. Profiles define the person/venue; import rows only corroborate it. */
async function loadCompleteIdentityEvidence(organisationId: string): Promise<CompleteIdentityEvidence> {
  const admin = adminSupabase();
  const [customerResult, sourceResult, locationResult, identityResult] = await Promise.all([
    readAllPages(async (from, to) => await admin.from("club_customers")
      .select("id,user_id,display_name,first_name,last_name,email,preferred_location_id", { count: "exact" })
      .eq("organisation_id", organisationId).order("id", { ascending: true }).range(from, to)),
    readAllPages(async (from, to) => await admin.from("club_member_import_rows")
      .select("id,batch_id,source_row_number,imported_customer_id,home_location_id,normalized_values,raw_values", { count: "exact" })
      .eq("organisation_id", organisationId).order("id", { ascending: true }).range(from, to)),
    readAllPages(async (from, to) => await admin.from("club_locations")
      .select("id,name", { count: "exact" }).eq("organisation_id", organisationId)
      .order("id", { ascending: true }).range(from, to)),
    readAllPages(async (from, to) => await admin.from("club_member_import_identities")
      .select("source_member_reference,customer_id", { count: "exact" })
      .eq("organisation_id", organisationId).eq("source_system", "clubmanager")
      .order("id", { ascending: true }).range(from, to)),
  ]);
  const failure = customerResult.error ?? sourceResult.error ?? locationResult.error ?? identityResult.error;
  if (failure) return { customers: [], sourceRows: [], customerCount: customerResult.count, sourceRowCount: sourceResult.count, error: failure.code ?? "READ_FAILED" };
  const customers = customerResult.rows as CompleteIdentityEvidence["customers"];
  const source = sourceResult.rows as Array<{ imported_customer_id: string | null; home_location_id: string | null; normalized_values: unknown; raw_values: unknown }>;
  const locations = new Map((locationResult.rows as Array<{ id: string; name: string }>).map(row => [row.id, row.name]));
  const identities = (identityResult.rows as Array<{ source_member_reference: string; customer_id: string }>).map(row => ({
    sourceMemberReference: row.source_member_reference, customerId: row.customer_id,
  }));
  const customersById = new Map(customers.map(customer => [customer.id, customer]));
  const normalizedRows = source.map(row => {
    const values = row.normalized_values && typeof row.normalized_values === "object" ? row.normalized_values as Record<string, unknown> : {};
    const raw = row.raw_values && typeof row.raw_values === "object" ? row.raw_values as Record<string, unknown> : {};
    const sourceLocation = row.home_location_id ? locations.get(row.home_location_id) ?? null : null;
    const imported = normalizeGoCardlessImportSourceRow(row.imported_customer_id, values, raw);
    const resolvedIdentity = resolveGoCardlessImportCustomerIdentity(row.imported_customer_id, imported.legacyReference, identities);
    const customer = resolvedIdentity.customerId ? customersById.get(resolvedIdentity.customerId) : null;
    const preferredLocation = customer?.preferred_location_id ? locations.get(customer.preferred_location_id) ?? null : null;
    const customerName = customer?.display_name?.trim() || [customer?.first_name, customer?.last_name].filter(Boolean).join(" ").trim();
    const normalizeName = (value: string) => value.normalize("NFKC").toLocaleLowerCase("en-GB").replace(/[^a-z0-9]/g, "");
    const sourceNameConflicts = Boolean(customerName && imported.memberLabel && normalizeName(customerName) !== normalizeName(imported.memberLabel));
    const sourceEmailConflicts = Boolean(customer?.email && imported.email
      && customer.email.trim().normalize("NFKC").toLocaleLowerCase("en-GB") !== imported.email.trim().normalize("NFKC").toLocaleLowerCase("en-GB"));
    const venueKey = (value: string | null) => {
      const normalized = value?.normalize("NFKC").toLocaleLowerCase("en-GB").replace(/[^a-z]/g, "") ?? "";
      return normalized.includes("carlton") ? "carlton" : normalized.includes("rotherham") ? "rotherham" : null;
    };
    const sourceVenueConflicts = Boolean((customer?.preferred_location_id && row.home_location_id
      && customer.preferred_location_id !== row.home_location_id)
      || (preferredLocation && imported.homeLocation && venueKey(preferredLocation) && venueKey(imported.homeLocation)
        && venueKey(preferredLocation) !== venueKey(imported.homeLocation)));
    return { ...imported, memberLabel: customer ? customerName || null : imported.memberLabel || null,
      email: customer ? customer.email?.trim() || null : imported.email || null,
      homeLocation: preferredLocation || sourceLocation || imported.homeLocation || null,
      evidenceConflict: resolvedIdentity.conflict || sourceNameConflicts || sourceEmailConflicts || sourceVenueConflicts,
      venueEvidenceConflict: sourceVenueConflicts };
  });
  // Profiles without retained import rows remain in the identity dataset but
  // do not acquire fabricated legacy or provider references.
  const customersWithRows = new Set(normalizedRows.flatMap(row => row.customerId ? [row.customerId] : []));
  for (const customer of customers) if (!customersWithRows.has(customer.id)) {
    normalizedRows.push({ customerId: customer.id, memberLabel: customer.display_name || [customer.first_name, customer.last_name].filter(Boolean).join(" "), email: customer.email,
      homeLocation: customer.preferred_location_id ? locations.get(customer.preferred_location_id) ?? null : null,
      memberId: null, membershipNumber: null, membershipRecordId: null, membershipName: null,
      billingAmount: null, billingInterval: null, nextPaymentDate: null, householdReference: null, payerReference: null,
      branchReference: null, legacyReference: null, providerCustomerReference: null, providerMandateReference: null, evidenceConflict: false, venueEvidenceConflict: false });
  }
  return { customers, sourceRows: normalizedRows, customerCount: customerResult.count, sourceRowCount: sourceResult.count, error: null };
}
const safeSqlState = (error: unknown) => {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" && /^[0-9A-Z]{5}$/.test(code) ? code : "UNKNOWN";
};

function accountReadStatuses(accounts: GoCardlessAccountKey[], results: PromiseSettledResult<Awaited<ReturnType<typeof retrieveGoCardlessAccountResources>>>[]): AccountStatus[] {
  return accounts.map((account, index) => {
    const result = results[index];
    if (result?.status === "fulfilled") {
      return { account, configured: true, resources: Object.fromEntries(Object.entries(result.value.resources).map(([key, values]) => [key, values.length])) as AccountStatus["resources"], reads: result.value.reads };
    }
    const failures = result?.status === "rejected" && result.reason instanceof GoCardlessAccountReadError ? result.reason.failures : [];
    return { account, configured: true, error: failures.length
      ? failures.map(item => item.reason === "http" ? `${item.resource}: HTTP ${item.status ?? "unknown"}` : `${item.resource}: ${item.reason === "invalid_response" ? "invalid provider response" : "request failed"}`).join(", ")
      : "Provider account read failed." };
  });
}

function buildMatchingSummary(evidence: CompleteIdentityEvidence, groups: ReturnType<typeof groupGoCardlessProviderRecords>, existingLinks: number, identityLinksAvailable: boolean) {
  const providerGroups = groups.length;
  const candidates = groups.flatMap(group => group.identityCandidates);
  const repeatedProviderIdentities=new Map<string,number>();
  for(const group of groups){
    const name=group.displayName?.normalize("NFKC").toLocaleLowerCase("en-GB").replace(/[^a-z0-9]/g,"")??"";
    const email=group.email?.trim().normalize("NFKC").toLocaleLowerCase("en-GB")??"";
    if(name&&email){const key=`${group.account}:${name}:${email}`;repeatedProviderIdentities.set(key,(repeatedProviderIdentities.get(key)??0)+1);}
  }
  const repeatedGroups=[...repeatedProviderIdentities.values()].filter(count=>count>1);
  return {
    clubCustomerProfilesRetrieved: evidence.customerCount,
    importedEvidenceRowsRetrieved: evidence.sourceRowCount,
    providerCustomersRetrieved: providerGroups,
    existingIdentityLinks: identityLinksAvailable ? existingLinks : null,
    exactIdentifierMatches: groups.filter(group => group.sourceMatchState === "exact" || group.sourceMatchState === "metadata_review").length,
    corroboratedIdentityCandidates: candidates.filter(row => row.matchBasis === "corroborated_identity").length,
    ambiguousMatches: groups.filter(group => group.identityReviewState === "ambiguous").length,
    sharedEmailProfiles: groups.filter(group => group.identityReviewReason?.includes("Email or identity is shared by multiple Club customer profiles")).length,
    duplicateProviderCustomers: repeatedGroups.reduce((sum, count) => sum + count, 0),
    potentialDuplicateIdentityGroups: repeatedGroups.length,
    additionalProviderRecordsInDuplicateGroups: repeatedGroups.reduce((sum,count)=>sum+count-1,0),
    householdOrPayerConflicts: groups.filter(group => group.identityReviewReason?.includes("Household or payer evidence")).length,
    venueMismatches: groups.filter(group => group.identityReviewReason?.includes("Venue evidence") || group.identityReviewReason?.includes("venue evidence") || group.identityReviewReason?.includes("home venue does not corroborate")).length,
    conflictingLegacyIdentities: groups.filter(group => group.identityReviewReason?.includes("legacy customer references")).length,
    conflictingImportedEvidence: groups.filter(group => group.identityReviewReason?.includes("Imported identity or venue evidence conflicts")).length,
    missingEvidence: groups.filter(group => group.identityReviewState === "missing_evidence").length,
    unmatchedCustomers: groups.filter(group => group.identityReviewState === "unmatched" && !group.linkedCustomerId).length,
    complete: !evidence.error && identityLinksAvailable,
  };
}

export async function readGoCardlessReconciliationAction(organisationId: string) {
  const client = await serverSupabase();
  const { data: { user } } = await client.auth.getUser();
  if (!user) return { ok: false as const, error: "Sign in with an authorised Club management account." };
  const context = await resolveClubOrganisationContext(client, user.id, organisationId);
  if (!context || context.organisation.slug !== "madhouse-gym" || !["owner", "gym_admin"].includes(context.role)) {
    return { ok: false as const, error: "Only Madhouse owners and authorised managers can view this reconciliation." };
  }

  const accounts: GoCardlessAccountKey[] = ["carlton", "rotherham"];
  const status: AccountStatus[] = accounts.map(account => {
    try { readGoCardlessAccountConfig(account); return { account, configured: true }; }
    catch { return { account, configured: false, error: "Account credentials are not fully configured." }; }
  });
  if (status.some(item => !item.configured)) return { ok: false as const, error: "Configure both account-specific GoCardless credentials before matching; a missing account could make a reference collision look unique.", accounts: status };

  const admin = adminSupabase();
  // Provider reads are independent of the local comparison queries. Run both
  // sides together so valid read-only account credentials can be verified
  // even when a local billing-table permission is broken.
  const [arrangementsResult, obligationsResult, paymentsResult, identityEvidence, snapshotResults] = await Promise.all([
    admin.from("club_membership_billing_arrangements").select("id,customer_id,membership_id,provider_account_key,provider_customer_reference,provider_subscription_reference,provider_plan_reference,amount_minor,currency,next_due_at,state").eq("organisation_id", organisationId).eq("provider_type", "gocardless"),
    admin.from("club_membership_billing_obligations").select("id,arrangement_id,last_payment_reference").eq("organisation_id", organisationId).eq("provider_type", "gocardless"),
    admin.from("club_membership_billing_payments").select("obligation_id,provider_reference").eq("organisation_id", organisationId),
    loadCompleteIdentityEvidence(organisationId),
    Promise.allSettled(accounts.map(account => retrieveGoCardlessAccountResources(account))),
  ]);
  const accountStatuses = accountReadStatuses(accounts, snapshotResults);
  const snapshots = snapshotResults.flatMap(result => result.status === "fulfilled" ? [result.value] : []);
  const sourceRows = identityEvidence.sourceRows;
  const unlinkedProviderGroups = groupGoCardlessProviderRecords(snapshots.map(snapshot => ({ account: snapshot.account, resources: snapshot.resources })), sourceRows);
  const identityLinksResult = await admin.rpc("club_list_gocardless_customer_identity_links", {
    p_actor_user_id: user.id, p_organisation_id: organisationId,
  });
  const identityLinks = identityLinksResult.data && typeof identityLinksResult.data === "object"
    ? (identityLinksResult.data as { links?: Array<{ account_key?: string; provider_customer_reference?: string; customer_id?: string }> }).links ?? []
    : [];
  const linkedByProvider = new Map(identityLinks.flatMap(link =>
    (link.account_key === "carlton" || link.account_key === "rotherham") && typeof link.provider_customer_reference === "string" && typeof link.customer_id === "string"
      ? [[`${link.account_key}:${link.provider_customer_reference}`, link.customer_id] as const] : []));
  const providerGroups = unlinkedProviderGroups.map(group => {
    const linkedCustomerId = linkedByProvider.get(`${group.account}:${group.customerReference}`) ?? null;
    return { ...group, linkedCustomerId, identityCandidates: identityLinksResult.error ? [] : group.identityCandidates };
  });
  const failedBillingRead = [
    ["arrangements", arrangementsResult.error],
    ["obligations", obligationsResult.error],
    ["payments", paymentsResult.error],
  ].find(([, error]) => !!error);
  if (failedBillingRead) {
    const [stage, error] = failedBillingRead;
    console.error("GoCardless reconciliation billing read failed", { stage, code: safeSqlState(error) });
    return { ok: false as const, error: `R12 billing records could not be read (${stage}). No records were changed.`, accounts: accountStatuses, providerGroups, sourceEvidenceAvailable: !identityEvidence.error, matchingSummary: buildMatchingSummary(identityEvidence, providerGroups, identityLinks.length, !identityLinksResult.error) };
  }
  if (identityEvidence.error) {
    console.error("GoCardless identity evidence read failed", { code: identityEvidence.error, customerCount: identityEvidence.customerCount, importRowCount: identityEvidence.sourceRowCount });
  }
  const membershipChoicesResult = await admin.from("club_memberships").select("id,product_id,status")
    .eq("organisation_id", organisationId).eq("status", "active").limit(1500);
  let membershipChoicesAvailable = !membershipChoicesResult.error;
  let membershipChoicesFailure: string | null = null;
  if (membershipChoicesResult.error) {
    membershipChoicesFailure = "active_memberships";
    console.error("GoCardless reconciliation member-choice read failed", { stage: membershipChoicesFailure, code: safeSqlState(membershipChoicesResult.error) });
  }
  const membershipChoices = membershipChoicesResult.data ?? [];
  const membershipIds = membershipChoices.map(row => row.id);
  const [holdersResult, productsResult] = membershipChoicesAvailable ? await Promise.all([
    membershipIds.length ? admin.from("club_membership_holders").select("membership_id,user_id,customer_id").eq("organisation_id", organisationId).in("membership_id", membershipIds) : Promise.resolve({ data: [], error: null }),
    admin.from("club_products").select("id,name").eq("organisation_id", organisationId).limit(1000),
  ]) : [
    { data: [], error: null }, { data: [], error: null },
  ] as const;
  const choiceReadFailure = holdersResult.error ? ["membership_holders", holdersResult.error] as const
    : productsResult.error ? ["membership_products", productsResult.error] as const : null;
  if (choiceReadFailure) {
    membershipChoicesAvailable = false;
    membershipChoicesFailure = choiceReadFailure[0];
    console.error("GoCardless reconciliation member-choice read failed", { stage: membershipChoicesFailure, code: safeSqlState(choiceReadFailure[1]) });
  }
  const customers = identityEvidence.customers.map(customer => ({ id: customer.id, user_id: customer.user_id, display_name: customer.display_name }));
  const customersByUser = new Map<string, Array<{ id: string; user_id: string | null; display_name: string | null }>>();
  for (const customer of customers) {
    if (!customer.user_id) continue;
    const group = customersByUser.get(customer.user_id) ?? [];
    group.push({ id: customer.id, user_id: customer.user_id, display_name: customer.display_name }); customersByUser.set(customer.user_id, group);
  }
  const productsById = new Map((productsResult.data ?? []).map(product => [product.id, product.name]));
  const membershipsById = new Map(membershipChoices.map(row => [row.id, row]));
  const memberChoices = (holdersResult.data ?? []).flatMap(holder => {
    const membership = membershipsById.get(holder.membership_id);
    const directCustomer = holder.customer_id ? customers.find(customer => customer.id === holder.customer_id) : null;
    const linkedCustomers = holder.user_id ? customersByUser.get(holder.user_id) ?? [] : [];
    const selected = directCustomer
      ? (directCustomer.user_id && holder.user_id && directCustomer.user_id !== holder.user_id ? [] : [directCustomer])
      : linkedCustomers.length === 1 ? linkedCustomers : [];
    if (!membership || selected.length !== 1) return [];
    return [{ membershipId: membership.id, customerId: selected[0].id, name: selected[0].display_name ?? "Member", productName: productsById.get(membership.product_id) ?? "Membership", status: membership.status }];
  });
  const accountReadErrors = snapshotResults.flatMap((result, index) => result.status === "rejected" ? [{
    account: accounts[index],
    failures: result.reason instanceof GoCardlessAccountReadError ? result.reason.failures : [],
  }] : []);
  if (accountReadErrors.length) {
    console.warn("GoCardless provider reconciliation read failed", { accounts: accountStatuses.map(row => ({ account: row.account, error: row.error, reads: row.reads })) });
    return { ok: false as const, error: "At least one GoCardless account rejected or failed a read request. Matching is paused until both accounts can be read; no records were changed.", accounts: accountStatuses, providerGroups, sourceEvidenceAvailable: !identityEvidence.error, matchingSummary: buildMatchingSummary(identityEvidence, providerGroups, identityLinks.length, !identityLinksResult.error) };
  }
  const obligations = obligationsResult.data ?? [];
  const arrangementForObligation = new Map(obligations.map(row => [row.id, row.arrangement_id]));
  const paymentReferencesByArrangement = new Map<string, Set<string>>();
  for (const row of obligations) {
    const ref = row.last_payment_reference;
    const arrangementId = row.arrangement_id;
    if (typeof ref === "string" && arrangementId) {
      const refs = paymentReferencesByArrangement.get(arrangementId) ?? new Set<string>();
      refs.add(ref); paymentReferencesByArrangement.set(arrangementId, refs);
    }
  }
  for (const row of paymentsResult.data ?? []) {
    const arrangementId = arrangementForObligation.get(row.obligation_id);
    if (!arrangementId || typeof row.provider_reference !== "string") continue;
    const refs = paymentReferencesByArrangement.get(arrangementId) ?? new Set<string>();
    refs.add(row.provider_reference); paymentReferencesByArrangement.set(arrangementId, refs);
  }

  const local: GoCardlessLocalReference[] = (arrangementsResult.data ?? []).map(row => ({
    accountKey: row.provider_account_key === "carlton" || row.provider_account_key === "rotherham" ? row.provider_account_key : null,
    arrangementId: row.id,
    customerId: row.customer_id,
    membershipId: row.membership_id,
    providerCustomerReference: row.provider_customer_reference,
    providerMandateReference: row.provider_subscription_reference,
    providerPlanReference: row.provider_plan_reference,
    providerPaymentReferences: [...(paymentReferencesByArrangement.get(row.id) ?? [])],
    amountMinor: row.amount_minor,
    currency: row.currency,
    nextDueAt: row.next_due_at,
    state: row.state,
  }));
  const matches = classifyGoCardlessMatches(snapshots, local);
  const importCandidates = snapshots.flatMap(snapshot => {
    const other = snapshots.find(item => item.account !== snapshot.account);
    return snapshot.resources.subscriptions.flatMap(subscription => {
      const nextDueAt = providerSubscriptionDueAt(subscription, snapshot.resources.payments);
      if (subscription.status !== "active" || !subscription.customerId || !subscription.mandateId
        || !nextDueAt || !Number.isFinite(Date.parse(nextDueAt))
        || !subscription.amountMinor || subscription.amountMinor <= 0 || subscription.currency !== "GBP"
        || !subscription.frequency || !["weekly", "monthly", "quarterly", "annual", "other"].includes(subscription.frequency)) return [];
      const customers = snapshot.resources.customers.filter(row => row.id === subscription.customerId);
      const mandates = snapshot.resources.mandates.filter(row => row.id === subscription.mandateId && row.customerId === subscription.customerId && row.status === "active");
      const accountCollision = Boolean(other && (other.resources.customers.some(row => row.id === subscription.customerId)
        || other.resources.mandates.some(row => row.id === subscription.mandateId)
        || other.resources.subscriptions.some(row => row.id === subscription.id || row.customerId === subscription.customerId || row.mandateId === subscription.mandateId)));
      const existing = local.some(row => row.providerCustomerReference === subscription.customerId && row.providerMandateReference === subscription.mandateId
        && (!row.providerPlanReference || row.providerPlanReference === subscription.id));
      if (customers.length !== 1 || mandates.length !== 1 || accountCollision || existing) return [];
      return [{ account: snapshot.account, providerCustomerReference: subscription.customerId, providerMandateReference: subscription.mandateId,
        providerPlanReference: subscription.id, amountMinor: subscription.amountMinor, currency: subscription.currency,
        frequency: subscription.frequency, nextDueAt }];
    });
  }).slice(0, 200);
  const mandateOnlyCandidates = buildGoCardlessMandateOnlyCandidates(
    snapshots.map(snapshot => ({ account: snapshot.account, resources: snapshot.resources })), sourceRows, local,
  ).filter(candidate => memberChoices.some(choice => choice.customerId === candidate.importedCustomerId));
  const accountSummaries: AccountStatus[] = snapshots.map(snapshot => ({
    account: snapshot.account,
    configured: true,
    resources: Object.fromEntries(Object.entries(snapshot.resources).map(([key, values]) => [key, values.length])) as AccountStatus["resources"],
    reads: snapshot.reads,
  }));
  console.info("GoCardless reconciliation completed", {
    deployment: process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 12) ?? "local",
    accounts: accountSummaries.map(row => ({ account: row.account, reads: row.reads, resources: row.resources })),
    localArrangements: local.length,
  });
  return {
    ok: true as const,
    checkedAt: new Date().toISOString(),
    deployment: process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 12) ?? "local",
    accounts: accountSummaries,
    providerGroups,
    identityLinksAvailable: !identityLinksResult.error,
    sourceEvidenceAvailable: !identityEvidence.error,
    sourceEvidenceUnavailableMessage: identityEvidence.error ? "Complete Club customer and import evidence could not be read; matching and approval are paused." : null,
    matchingSummary: buildMatchingSummary(identityEvidence, providerGroups, identityLinks.length, !identityLinksResult.error),
    localArrangementCount: local.length,
    classificationCounts: {
      matched: matches.filter(row => row.classification === "matched").length,
      unmatched: matches.filter(row => row.classification === "unmatched").length,
      ambiguous: matches.filter(row => row.classification === "ambiguous").length,
      needsAccountLink: matches.filter(row => row.classification === "needs_account_link").length,
      paymentImportReview: matches.filter(row => row.classification === "import_review").length,
    },
    matches: matches.slice(0, 500),
    memberChoices,
    membershipChoicesAvailable,
    membershipChoicesUnavailableMessage: membershipChoicesAvailable ? null : "Provider records were retrieved, but verified R12 membership choices are unavailable. Arrangement and payment import actions are disabled until this is resolved.",
    importCandidates,
    mandateOnlyCandidates,
    previewOnly: true as const,
    note: "Provider records are fetched live and compared only by exact provider references. Explicitly reviewed arrangement registration and confirmed historical-payment import are separate audited actions; neither contacts the provider to create a collection.",
  };
}

/** Persist the provider's current payment records in R12's billing transaction
 * ledger. Exact mapped arrangements are associated; all others remain visible
 * as unallocated. This action performs no provider-side write or collection. */
export async function importGoCardlessFinancialTransactions(input: { organisationId: string; reason: string }) {
  const client = await serverSupabase();
  const { data: { user } } = await client.auth.getUser();
  if (!user) return { ok: false as const, error: "Sign in with an authorised Club management account." };
  const context = await resolveClubOrganisationContext(client, user.id, input.organisationId);
  if (!context || context.organisation.slug !== "madhouse-gym" || !["owner", "gym_admin"].includes(context.role)) {
    return { ok: false as const, error: "Only Madhouse owners and authorised managers can import provider transaction records." };
  }
  const reason = input.reason.trim();
  if (reason.length < 10 || reason.length > 500) return { ok: false as const, error: "Enter the reconciliation evidence and reason (10–500 characters)." };
  const admin = adminSupabase();
  const accounts: GoCardlessAccountKey[] = ["carlton", "rotherham"];
  const snapshots = await Promise.allSettled(accounts.map(account => retrieveGoCardlessAccountResources(account)));
  const results: Array<{ account: GoCardlessAccountKey; imported: number; updated: number; linked: number; unallocated: number; unchanged: number; failed: number; providerReadFailed?: boolean; failureCode?: string; validationFailures?: Record<string, number>; coverageAllocated?: number; coverageNeedsReview?: number; coverageReviews?: Array<{ reference: string; reason: string; candidateMembershipIds: string[] }> }> = [];
  for (let accountIndex = 0; accountIndex < accounts.length; accountIndex += 1) {
    const account = accounts[accountIndex];
    const snapshotResult = snapshots[accountIndex];
    if (snapshotResult.status !== "fulfilled") {
      results.push({ account, imported: 0, updated: 0, linked: 0, unallocated: 0, unchanged: 0, failed: 0,
        providerReadFailed: true, failureCode: snapshotResult.reason instanceof GoCardlessAccountReadError ? "PROVIDER_READ_FAILED" : "PROVIDER_UNAVAILABLE" });
      continue;
    }
    const prepared = prepareGoCardlessFinancialImport(account, snapshotResult.value.resources.payments, snapshotResult.value.resources.mandates, snapshotResult.value.resources.subscriptions);
    const validationFailures = prepared.validationFailures;
    let failed = prepared.failed;
    let failureCode = failed ? "PROVIDER_RECORD_INVALID" : undefined;
    const rows = prepared.rows;
    let imported = 0, updated = 0, linked = 0, unallocated = 0, unchanged = 0;
    const batches = Array.from({ length: Math.ceil(rows.length / 100) }, (_, index) => rows.slice(index * 100, (index + 1) * 100));
    const batchResults = await Promise.all(batches.map(p_transactions => admin.rpc("club_import_gocardless_financial_batch", {
      p_actor_user_id: user.id, p_organisation_id: input.organisationId,
      p_account_key: account, p_transactions, p_reason: reason,
    })));
    for (const [index, batchResult] of batchResults.entries()) {
      if (batchResult.error || !batchResult.data || typeof batchResult.data !== "object") {
        failed += batches[index].length;
        const code = batchResult.error?.code;
        failureCode = typeof code === "string" && /^[0-9A-Z]{5}$/.test(code) ? `SQLSTATE_${code}` : "DATABASE_BATCH_FAILED";
        continue;
      }
      const outcome = batchResult.data as { imported?: number; updated?: number; linked?: number; unallocated?: number; unchanged?: number };
      imported += Number(outcome.imported ?? 0); updated += Number(outcome.updated ?? 0); linked += Number(outcome.linked ?? 0);
      unallocated += Number(outcome.unallocated ?? 0); unchanged += Number(outcome.unchanged ?? 0);
    }
    let coverageAllocated = 0;
    let coverageNeedsReview = 0;
    const coverageReviews: Array<{ reference: string; reason: string; candidateMembershipIds: string[] }> = [];
    for (const row of rows) {
      const period = row.membership_coverage_evidence;
      if (!period) continue;
      const { data: importedPayment, error: paymentLookupError } = await admin.from("club_provider_financial_transactions")
        .select("id").eq("organisation_id", input.organisationId).eq("provider_type", "gocardless")
        .eq("provider_account_key", account).eq("provider_transaction_reference", row.provider_payment_reference).maybeSingle();
      if (paymentLookupError || !importedPayment?.id) {
        coverageNeedsReview += 1;
        coverageReviews.push({ reference: row.provider_payment_reference, reason: "payment_not_found_in_imported_ledger", candidateMembershipIds: [] });
        continue;
      }
      const { data: allocation, error: allocationError } = await admin.rpc("club_allocate_verified_legacy_membership_payment", {
        p_actor_user_id: user.id,
        p_organisation_id: input.organisationId,
        p_provider_transaction_id: importedPayment.id,
        p_membership_id: null,
        p_coverage_start_at: period.coverage_start_at,
        p_coverage_end_at: period.coverage_end_at,
        p_provider_evidence: {
          provider_transaction_reference: row.provider_payment_reference,
          provider_customer_reference: row.provider_customer_reference,
          provider_subscription_reference: period.subscription_reference,
          mandate_reference: row.provider_mandate_reference,
          amount_minor: String(row.amount_minor), currency: row.currency,
        },
        p_reason: reason,
      });
      if (allocationError) {
        coverageNeedsReview += 1;
        coverageReviews.push({ reference: row.provider_payment_reference, reason: allocationError.code ?? "allocation_rejected", candidateMembershipIds: [] });
        continue;
      }
      if ((allocation as { allocated?: boolean } | null)?.allocated) coverageAllocated += 1;
      else {
        coverageNeedsReview += 1;
        const result = allocation as { reason?: string; candidate_membership_ids?: unknown } | null;
        coverageReviews.push({ reference: row.provider_payment_reference, reason: result?.reason ?? "allocation_not_completed",
          candidateMembershipIds: Array.isArray(result?.candidate_membership_ids) ? result.candidate_membership_ids.filter((id): id is string => typeof id === "string") : [] });
      }
    }
    results.push({ account, imported, updated, linked, unallocated, unchanged, failed,
      ...(failureCode ? { failureCode } : {}), ...(failed ? { validationFailures } : {}), coverageAllocated, coverageNeedsReview,
      ...(coverageReviews.length ? { coverageReviews } : {}) });
  }
  return { ok: true as const, accounts: results, changesMade: results.some(row => row.imported > 0) };
}

/** Explicitly approve a selected batch of exact-reference mandate-only
 * candidates. Eligibility is recalculated from both live accounts and the
 * complete source-import rows before any local mapping is written. */
export async function approveMandateOnlyGoCardlessMappings(input: {
  organisationId: string;
  reason: string;
  selections: Array<{ account: GoCardlessAccountKey; customerId: string; membershipId: string; importedCustomerId: string; providerCustomerReference: string; providerMandateReference: string; amountMinor: number; currency: string; frequency: string; nextDueAt: string }>;
}) {
  const client = await serverSupabase();
  const { data: { user } } = await client.auth.getUser();
  if (!user) return { ok: false as const, error: "Sign in with an authorised Club management account." };
  const context = await resolveClubOrganisationContext(client, user.id, input.organisationId);
  if (!context || context.organisation.slug !== "madhouse-gym" || !["owner", "gym_admin"].includes(context.role)) {
    return { ok: false as const, error: "Only Madhouse owners and authorised managers can approve these mappings." };
  }
  const reason = input.reason.trim();
  if (reason.length < 10 || reason.length > 500 || input.selections.length < 1 || input.selections.length > 100
    || input.selections.some(row => row.customerId !== row.importedCustomerId)
    || new Set(input.selections.map(row => `${row.account}:${row.providerMandateReference}`)).size !== input.selections.length
    || new Set(input.selections.map(row => row.membershipId)).size !== input.selections.length) {
    return { ok: false as const, error: "Select 1–100 distinct exact imported member and mandate matches and enter the review evidence." };
  }
  try {
    const admin = adminSupabase();
    const [snapshots, identityEvidence, existingResult] = await Promise.all([
      Promise.all(["carlton", "rotherham"].map(account => retrieveGoCardlessAccountResources(account as GoCardlessAccountKey))),
      loadCompleteIdentityEvidence(input.organisationId),
      admin.from("club_membership_billing_arrangements").select("id,customer_id,membership_id,provider_account_key,provider_customer_reference,provider_subscription_reference,provider_plan_reference,amount_minor,currency,next_due_at,state").eq("organisation_id", input.organisationId).eq("provider_type", "gocardless"),
    ]);
    if (identityEvidence.error || existingResult.error) return { ok: false as const, error: "The complete customer, import or current billing evidence could not be verified. No mappings were changed." };
    const sourceRows = identityEvidence.sourceRows;
    const local: GoCardlessLocalReference[] = (existingResult.data ?? []).map(row => ({
      accountKey: row.provider_account_key as GoCardlessAccountKey | null, arrangementId: row.id,
      customerId: row.customer_id, membershipId: row.membership_id,
      providerCustomerReference: row.provider_customer_reference, providerMandateReference: row.provider_subscription_reference,
      providerPlanReference: row.provider_plan_reference, providerPaymentReferences: [], amountMinor: row.amount_minor,
      currency: row.currency, nextDueAt: row.next_due_at, state: row.state,
    }));
    const candidates = buildGoCardlessMandateOnlyCandidates(snapshots.map(snapshot => ({ account: snapshot.account, resources: snapshot.resources })), sourceRows, local);
    const approved = input.selections.flatMap(selection => {
      const match = candidates.find(row => row.account === selection.account && row.importedCustomerId === selection.importedCustomerId
        && row.customerReference === selection.providerCustomerReference && row.mandateReference === selection.providerMandateReference
        && row.amountMinor === selection.amountMinor && row.currency === selection.currency && row.frequency === selection.frequency
        && row.nextDueAt === selection.nextDueAt);
      return match ? [{ selection, match }] : [];
    });
    if (approved.length !== input.selections.length) return { ok: false as const, error: "One or more selected mandate or source schedule records changed. Refresh the preview; no mappings were changed." };
    const results = await Promise.all(approved.map(async ({ selection, match }) => {
      const { data, error } = match.identityEvidence === "verified_provider_metadata"
        ? await admin.rpc("club_import_verified_gocardless_arrangement_from_metadata", {
          p_actor_user_id: user.id, p_organisation_id: input.organisationId, p_customer_id: selection.customerId,
          p_membership_id: selection.membershipId, p_account_key: selection.account,
          p_provider_customer_reference: match.customerReference, p_provider_mandate_reference: match.mandateReference,
          p_amount_minor: match.amountMinor, p_currency: match.currency, p_frequency: match.frequency,
          p_next_due_at: parseProviderDueAt(match.nextDueAt), p_legacy_reference: match.legacyReference, p_reason: reason,
        })
        : await admin.rpc("club_import_verified_gocardless_arrangement", {
          p_actor_user_id: user.id, p_organisation_id: input.organisationId, p_customer_id: selection.customerId,
          p_membership_id: selection.membershipId, p_account_key: selection.account,
          p_provider_customer_reference: match.customerReference, p_provider_mandate_reference: match.mandateReference,
          p_provider_plan_reference: null, p_amount_minor: match.amountMinor, p_currency: match.currency,
          p_frequency: match.frequency, p_next_due_at: parseProviderDueAt(match.nextDueAt), p_reason: reason,
        });
      const value = data && typeof data === "object" ? data as { already_registered?: boolean } : null;
      return { success: !error && Boolean(value), already: value?.already_registered === true,
        code: error ? safeSqlState(error) : !value ? "INVALID_RESULT" : null };
    }));
    return { ok: true as const, selected: results.length, registered: results.filter(row => row.success && !row.already).length,
      alreadyRegistered: results.filter(row => row.success && row.already).length,
      failed: results.filter(row => !row.success).length,
      failureCodes: [...new Set(results.flatMap(row => row.code ? [row.code] : []))] };
  } catch {
    return { ok: false as const, error: "Live provider or identity revalidation failed. No unverified mapping was applied." };
  }
}

/** Register a provider-existing contract only after the manager maps its exact
 * customer, active membership and R12 holder. The database stores it as external
 * and the collection worker permanently excludes that arrangement. */
export async function registerExternalGoCardlessArrangement(input: {
  organisationId: string; account: GoCardlessAccountKey; customerId: string; membershipId: string;
  providerCustomerReference: string; providerMandateReference: string; providerPlanReference: string | null;
  amountMinor: number; currency: string; frequency: string; nextDueAt: string; importedCustomerId?: string; reason: string;
}) {
  const client = await serverSupabase();
  const { data: { user } } = await client.auth.getUser();
  if (!user) return { ok: false as const, error: "Sign in with an authorised Club management account." };
  const context = await resolveClubOrganisationContext(client, user.id, input.organisationId);
  if (!context || context.organisation.slug !== "madhouse-gym" || !["owner", "gym_admin"].includes(context.role)) return { ok: false as const, error: "Only Madhouse owners and authorised managers can register a verified arrangement." };
  const reason = input.reason.trim();
  if (reason.length < 10 || reason.length > 500) return { ok: false as const, error: "Enter the verification evidence and reason (10–500 characters)." };
  if (!input.providerPlanReference && (!input.importedCustomerId || input.customerId !== input.importedCustomerId)) {
    return { ok: false as const, error: "A mandate-only schedule must remain attached to its exact imported Club customer." };
  }
  try {
    const snapshots = await Promise.all((["carlton", "rotherham"] as const).map(account => retrieveGoCardlessAccountResources(account)));
    const target = snapshots.find(snapshot => snapshot.account === input.account);
    const other = snapshots.find(snapshot => snapshot.account !== input.account);
    const customers = target?.resources.customers.filter(row => row.id === input.providerCustomerReference) ?? [];
    const mandates = target?.resources.mandates.filter(row => row.id === input.providerMandateReference && row.customerId === input.providerCustomerReference && row.status === "active") ?? [];
    const subscriptions = input.providerPlanReference ? target?.resources.subscriptions.filter(row => row.id === input.providerPlanReference && row.customerId === input.providerCustomerReference && row.mandateId === input.providerMandateReference && row.status === "active") ?? [] : [];
    const collision = Boolean(other && (other.resources.customers.some(row => row.id === input.providerCustomerReference)
      || other.resources.mandates.some(row => row.id === input.providerMandateReference)
      || (input.providerPlanReference && other.resources.subscriptions.some(row => row.id === input.providerPlanReference))));
    const subscription = subscriptions[0];
    let amountMinor = subscription?.amountMinor ?? input.amountMinor;
    let currency = subscription?.currency ?? input.currency;
    let frequency = subscription?.frequency ?? input.frequency;
    let nextDueAt = subscription && target ? providerSubscriptionDueAt(subscription, target.resources.payments) : input.nextDueAt;
    let sourceCandidate: ReturnType<typeof buildGoCardlessMandateOnlyCandidates>[number] | null = null;
    if (!input.providerPlanReference) {
      const identityEvidence = await loadCompleteIdentityEvidence(input.organisationId);
      const sourceRows = identityEvidence.sourceRows;
      sourceCandidate = buildGoCardlessMandateOnlyCandidates(
        snapshots.map(snapshot => ({ account: snapshot.account, resources: snapshot.resources })), sourceRows, [],
      ).find(row => row.account === input.account && row.customerReference === input.providerCustomerReference
        && row.mandateReference === input.providerMandateReference && row.importedCustomerId === input.importedCustomerId) ?? null;
      if (identityEvidence.error || !sourceCandidate || sourceCandidate.amountMinor !== input.amountMinor || sourceCandidate.currency !== input.currency
        || sourceCandidate.frequency !== input.frequency || sourceCandidate.nextDueAt !== input.nextDueAt) {
        return { ok: false as const, error: "The mandate has no single, matching Club Manager schedule with exact customer and mandate references. No records were changed." };
      }
      amountMinor = sourceCandidate.amountMinor; currency = sourceCandidate.currency;
      frequency = sourceCandidate.frequency; nextDueAt = sourceCandidate.nextDueAt;
    }
    if (customers.length !== 1 || mandates.length !== 1 || mandates[0].status !== "active"
      || (input.providerPlanReference ? subscriptions.length !== 1 : subscriptions.some(row => row.mandateId === input.providerMandateReference))
      || collision || !Number.isSafeInteger(amountMinor) || amountMinor <= 0 || currency !== "GBP"
      || !["weekly", "monthly", "quarterly", "annual", "other"].includes(frequency) || !nextDueAt) {
      return { ok: false as const, error: "The selected customer, mandate and schedule are not one verified active arrangement. No records were changed." };
    }
    const { data, error } = !input.providerPlanReference && sourceCandidate?.identityEvidence === "verified_provider_metadata"
      ? await adminSupabase().rpc("club_import_verified_gocardless_arrangement_from_metadata", {
        p_actor_user_id: user.id, p_organisation_id: input.organisationId, p_customer_id: input.customerId, p_membership_id: input.membershipId,
        p_account_key: input.account, p_provider_customer_reference: input.providerCustomerReference,
        p_provider_mandate_reference: input.providerMandateReference, p_amount_minor: amountMinor, p_currency: currency,
        p_frequency: frequency, p_next_due_at: parseProviderDueAt(nextDueAt), p_legacy_reference: sourceCandidate.legacyReference, p_reason: reason,
      })
      : await adminSupabase().rpc("club_import_verified_gocardless_arrangement", {
        p_actor_user_id: user.id, p_organisation_id: input.organisationId, p_customer_id: input.customerId, p_membership_id: input.membershipId,
        p_account_key: input.account, p_provider_customer_reference: input.providerCustomerReference,
        p_provider_mandate_reference: input.providerMandateReference, p_provider_plan_reference: input.providerPlanReference,
        p_amount_minor: amountMinor, p_currency: currency, p_frequency: frequency,
        p_next_due_at: parseProviderDueAt(nextDueAt), p_reason: reason,
      });
    if (error || !data) return { ok: false as const, error: "The audited GoCardless mapping was not saved. No provider collection was created." };
    return { ok: true as const, alreadyRegistered: Boolean((data as { already_registered?: boolean }).already_registered) };
  } catch {
    return { ok: false as const, error: "Provider verification failed. No records were changed." };
  }
}

type ApprovedGoCardlessIdentity = { account: GoCardlessAccountKey; providerCustomerReference: string; customerId: string };

async function readIdentityEvidence(organisationId: string) {
  const accounts: GoCardlessAccountKey[] = ["carlton", "rotherham"];
  const [snapshotResults, identityEvidence] = await Promise.all([
    Promise.allSettled(accounts.map(account => retrieveGoCardlessAccountResources(account))),
    loadCompleteIdentityEvidence(organisationId),
  ]);
  if (identityEvidence.error || snapshotResults.some(result => result.status === "rejected")) return null;
  const snapshots = snapshotResults.flatMap(result => result.status === "fulfilled" ? [result.value] : []);
  const sourceRows = identityEvidence.sourceRows;
  const groups = groupGoCardlessProviderRecords(snapshots.map(snapshot => ({ account: snapshot.account, resources: snapshot.resources })), sourceRows);
  return { snapshots, groups, identityEvidence };
}

export async function approveGoCardlessCustomerIdentity(input: {
  organisationId: string; account: GoCardlessAccountKey; providerCustomerReference: string; customerId: string;
  matchBasis: "provider_member_metadata" | "imported_provider_references" | "corroborated_identity" | "manual_verified"; reason: string;
}) {
  const client = await serverSupabase();
  const { data: { user } } = await client.auth.getUser();
  if (!user) return { ok: false as const, error: "Sign in with an authorised Club management account." };
  const context = await resolveClubOrganisationContext(client, user.id, input.organisationId);
  if (!context || context.organisation.slug !== "madhouse-gym" || !["owner", "gym_admin"].includes(context.role)) return { ok: false as const, error: "Only Madhouse owners and authorised managers can approve provider customer links." };
  const reason = input.reason.trim();
  if (reason.length < 10 || reason.length > 500) return { ok: false as const, error: "Enter the evidence reviewed and reason (10–500 characters)." };
  const evidence = await readIdentityEvidence(input.organisationId);
  if (!evidence) return { ok: false as const, error: "Provider and imported identity evidence could not be rechecked. No links were changed." };
  const target = evidence.groups.find(group => group.account === input.account && group.customerReference === input.providerCustomerReference);
  if (!target || !evidence.identityEvidence.customers.some(row => row.id === input.customerId)) return { ok: false as const, error: "The provider record or selected R12 customer could not be verified. Refresh and review again." };
  if (input.matchBasis !== "manual_verified") {
    const candidate = target.identityCandidates.find(row => row.customerId === input.customerId && row.matchBasis === input.matchBasis);
    if (!candidate) return { ok: false as const, error: "That provider customer is no longer an unambiguous candidate for this member. Refresh and review again." };
  }
  if (evidence.snapshots.some(snapshot => snapshot.account !== input.account && snapshot.resources.customers.some(row => row.id === input.providerCustomerReference))) {
    return { ok: false as const, error: "The provider customer reference also appears in the other account. Individual account review is required." };
  }
  const { data, error } = await adminSupabase().rpc("club_link_verified_gocardless_customer", {
    p_actor_user_id: user.id, p_organisation_id: input.organisationId, p_account_key: input.account,
    p_provider_customer_reference: input.providerCustomerReference, p_customer_id: input.customerId,
    p_match_basis: input.matchBasis, p_reason: reason,
  });
  if (error || !data) return { ok: false as const, error: "The audited provider customer link was not saved. No collection was initiated." };
  return { ok: true as const, result: data as { already_linked: boolean; transactions_associated: number } };
}

export async function bulkApproveGoCardlessCustomerIdentities(input: {
  organisationId: string; selections: Array<ApprovedGoCardlessIdentity & { matchBasis: "provider_member_metadata" | "imported_provider_references" | "corroborated_identity" }>; reason: string;
}) {
  const client = await serverSupabase();
  const { data: { user } } = await client.auth.getUser();
  if (!user) return { ok: false as const, error: "Sign in with an authorised Club management account." };
  const context = await resolveClubOrganisationContext(client, user.id, input.organisationId);
  if (!context || context.organisation.slug !== "madhouse-gym" || !["owner", "gym_admin"].includes(context.role)) return { ok: false as const, error: "Only Madhouse owners and authorised managers can approve provider customer links." };
  const reason = input.reason.trim();
  if (reason.length < 10 || reason.length > 500 || !input.selections.length || input.selections.length > 500) return { ok: false as const, error: "The reviewed candidate batch or audit reason is invalid." };
  const evidence = await readIdentityEvidence(input.organisationId);
  if (!evidence) return { ok: false as const, error: "Provider and imported identity evidence could not be rechecked. No links were changed." };
  const links = input.selections.map(selection => {
    const group = evidence.groups.find(row => row.account === selection.account && row.customerReference === selection.providerCustomerReference);
    const candidate = group?.identityCandidates.find(row => row.customerId === selection.customerId && row.matchBasis === selection.matchBasis
      && (row.bulkSafe || row.bulkReviewEligible));
    const accountCollision = evidence.snapshots.some(snapshot => snapshot.account !== selection.account
      && snapshot.resources.customers.some(row => row.id === selection.providerCustomerReference));
    return candidate && !accountCollision && (!group?.linkedCustomerId || group.linkedCustomerId===selection.customerId) ? {
      account: selection.account, provider_customer_reference: selection.providerCustomerReference,
      customer_id: selection.customerId, match_basis: selection.matchBasis,
    } : null;
  });
  if (links.some(link => link === null) || new Set(input.selections.map(row => `${row.account}:${row.providerCustomerReference}`)).size !== input.selections.length) {
    return { ok: false as const, error: "At least one selected match no longer has unique server-side identity and venue evidence. No links were changed." };
  }
  // Validate the full snapshot before writing, then use small server-side
  // batches of individually idempotent links so one exception cannot roll
  // back successful records or hide which records need a retry.
  const admin = adminSupabase();
  let linked = 0, already_linked = 0, transactions_associated = 0;
  const failures: Array<{ account: GoCardlessAccountKey; providerCustomerReference: string; customerId: string; error: string }> = [];
  for (let offset = 0; offset < input.selections.length; offset += 25) {
    for (const selection of input.selections.slice(offset, offset + 25)) {
      const { data, error } = await admin.rpc("club_link_verified_gocardless_customer", {
        p_actor_user_id: user.id, p_organisation_id: input.organisationId,
        p_account_key: selection.account, p_provider_customer_reference: selection.providerCustomerReference,
        p_customer_id: selection.customerId, p_match_basis: selection.matchBasis, p_reason: reason,
      });
      if (error || !data) {
        const code = error && typeof error === "object" && "code" in error && typeof error.code === "string" ? error.code : "UNKNOWN";
        failures.push({ account: selection.account, providerCustomerReference: selection.providerCustomerReference,
          customerId: selection.customerId, error: code });
        continue;
      }
      const result = data as { already_linked?: boolean; transactions_associated?: number };
      if (result.already_linked) already_linked++; else linked++;
      transactions_associated += result.transactions_associated ?? 0;
    }
  }
  return { ok: true as const, result: { processed: linked + already_linked + failures.length, linked,
    already_linked, transactions_associated, failed: failures.length, failures } };
}

function parseProviderDueAt(value: string): string {
  const parsed = /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(`${value}T12:00:00.000Z`) : new Date(value);
  if (!Number.isFinite(parsed.getTime())) throw new Error("Provider due date is invalid");
  return parsed.toISOString();
}

function providerSubscriptionDueAt(subscription: { id: string; customerId: string | null; mandateId: string | null; nextDueAt?: string | null }, payments: Awaited<ReturnType<typeof retrieveGoCardlessAccountResources>>["resources"]["payments"]): string | null {
  if (subscription.nextDueAt && Number.isFinite(Date.parse(subscription.nextDueAt))) return subscription.nextDueAt;
  const scheduledDates = payments.filter(payment =>
    (payment.status === "pending_submission" || payment.status === "submitted")
    && payment.customerId === subscription.customerId && payment.mandateId === subscription.mandateId
    && payment.subscriptionId === subscription.id && payment.chargeDate && /^\d{4}-\d{2}-\d{2}$/.test(payment.chargeDate),
  ).map(payment => payment.chargeDate!).sort();
  return scheduledDates[0] ?? null;
}

/** Import a confirmed provider payment with a manager-attested coverage window.
 * Both ends of the coverage period are explicit and audited; membership dates
 * and status are never changed. */
export async function importVerifiedGoCardlessHistoricalPayment(input: {
  organisationId: string; account: GoCardlessAccountKey; arrangementId: string; paymentReference: string;
  coverageStart: string; coverageEnd: string; reason: string;
}) {
  const client = await serverSupabase();
  const { data: { user } } = await client.auth.getUser();
  if (!user) return { ok: false as const, error: "Sign in with an authorised Club management account." };
  const context = await resolveClubOrganisationContext(client, user.id, input.organisationId);
  if (!context || context.organisation.slug !== "madhouse-gym" || !["owner", "gym_admin"].includes(context.role)) return { ok: false as const, error: "Only Madhouse owners and authorised managers can import payment evidence." };
  const reason = input.reason.trim();
  if (reason.length < 10 || reason.length > 500 || !/^\d{4}-\d{2}-\d{2}$/.test(input.coverageStart) || !/^\d{4}-\d{2}-\d{2}$/.test(input.coverageEnd) || !/^PM[A-Za-z0-9_-]+$/.test(input.paymentReference)) return { ok: false as const, error: "Enter a valid payment, coverage period and evidence reason." };
  try {
    const admin = adminSupabase();
    const [arrangementResult, ...snapshots] = await Promise.all([
      admin.from("club_membership_billing_arrangements").select("id,organisation_id,provider_type,provider_account_key,provider_customer_reference,provider_subscription_reference,provider_plan_reference,collection_control").eq("id", input.arrangementId).eq("organisation_id", input.organisationId).maybeSingle(),
      ...(["carlton", "rotherham"] as const).map(account => retrieveGoCardlessAccountResources(account)),
    ]);
    const arrangement = arrangementResult.data;
    if (arrangementResult.error || !arrangement || arrangement.provider_type !== "gocardless" || arrangement.collection_control !== "external" || arrangement.provider_account_key !== input.account) return { ok: false as const, error: "The external R12 arrangement could not be verified. No records were changed." };
    const target = snapshots.find(snapshot => snapshot.account === input.account);
    const other = snapshots.find(snapshot => snapshot.account !== input.account);
    const payments = target?.resources.payments.filter(row => row.id === input.paymentReference && row.status === "paid_out") ?? [];
    const payment = payments[0];
    const collision = Boolean(other && other.resources.payments.some(row => row.id === input.paymentReference));
    if (payments.length !== 1 || collision || !payment || payment.customerId !== arrangement.provider_customer_reference
      || payment.mandateId !== arrangement.provider_subscription_reference
      || (arrangement.provider_plan_reference && payment.subscriptionId !== arrangement.provider_plan_reference)
      || !payment.amountMinor || payment.currency !== "GBP" || (!payment.createdAt && !payment.chargeDate)) return { ok: false as const, error: "The provider has no unique settled payment matching this arrangement. No records were changed." };
    const start = new Date(`${input.coverageStart}T00:00:00.000Z`);
    const exclusiveEnd = new Date(`${input.coverageEnd}T00:00:00.000Z`);
    exclusiveEnd.setUTCDate(exclusiveEnd.getUTCDate() + 1);
    if (!Number.isFinite(start.getTime()) || !Number.isFinite(exclusiveEnd.getTime()) || exclusiveEnd <= start) return { ok: false as const, error: "The covered dates are invalid." };
    const { data, error } = await admin.rpc("club_import_verified_gocardless_payment", {
      p_actor_user_id: user.id, p_organisation_id: input.organisationId, p_arrangement_id: input.arrangementId, p_account_key: input.account,
      p_provider_payment_reference: payment.id, p_provider_status: payment.status, p_amount_minor: payment.amountMinor,
      p_currency: payment.currency, p_charge_date: payment.chargeDate,
      p_occurred_at: payment.createdAt ?? new Date(`${payment.chargeDate}T12:00:00.000Z`).toISOString(),
      p_coverage_start_at: start.toISOString(), p_coverage_end_at: exclusiveEnd.toISOString(), p_reason: reason,
    });
    if (error || !data) return { ok: false as const, error: "The audited historical payment was not imported. No membership status or dates were changed." };
    return { ok: true as const, alreadyImported: Boolean((data as { already_imported?: boolean }).already_imported) };
  } catch {
    return { ok: false as const, error: "Provider payment verification failed. No records were changed." };
  }
}

/** Register an already-existing pending debit against a verified external
 * arrangement so subsequent signed provider events can reconcile it. It does
 * not create a payment ledger entry or trigger a replacement collection. */
export async function registerPendingGoCardlessPayment(input: {
  organisationId: string; account: GoCardlessAccountKey; arrangementId: string; paymentReference: string; reason: string;
}) {
  const client = await serverSupabase();
  const { data: { user } } = await client.auth.getUser();
  if (!user) return { ok: false as const, error: "Sign in with an authorised Club management account." };
  const context = await resolveClubOrganisationContext(client, user.id, input.organisationId);
  if (!context || context.organisation.slug !== "madhouse-gym" || !["owner", "gym_admin"].includes(context.role)) return { ok: false as const, error: "Only Madhouse owners and authorised managers can register a pending payment." };
  const reason = input.reason.trim();
  if (reason.length < 10 || reason.length > 500 || !/^PM[A-Za-z0-9_-]+$/.test(input.paymentReference)) return { ok: false as const, error: "Enter provider evidence and a reason (10–500 characters)." };
  try {
    const admin = adminSupabase();
    const [arrangementResult, ...snapshots] = await Promise.all([
      admin.from("club_membership_billing_arrangements").select("id,organisation_id,provider_type,provider_account_key,provider_customer_reference,provider_subscription_reference,provider_plan_reference,collection_control").eq("id", input.arrangementId).eq("organisation_id", input.organisationId).maybeSingle(),
      ...(["carlton", "rotherham"] as const).map(account => retrieveGoCardlessAccountResources(account)),
    ]);
    const arrangement = arrangementResult.data;
    if (arrangementResult.error || !arrangement || arrangement.provider_type !== "gocardless" || arrangement.collection_control !== "external" || arrangement.provider_account_key !== input.account) return { ok: false as const, error: "The external R12 arrangement could not be verified. No records were changed." };
    const target = snapshots.find(snapshot => snapshot.account === input.account);
    const other = snapshots.find(snapshot => snapshot.account !== input.account);
    const payments = target?.resources.payments.filter(row => row.id === input.paymentReference && ["pending_submission", "submitted", "confirmed"].includes(row.status)) ?? [];
    const payment = payments[0];
    const otherAccountCollision = Boolean(other?.resources.payments.some(row => row.id === input.paymentReference));
    if (payments.length !== 1 || otherAccountCollision || !payment || payment.customerId !== arrangement.provider_customer_reference
      || payment.mandateId !== arrangement.provider_subscription_reference
      || (arrangement.provider_plan_reference && payment.subscriptionId !== arrangement.provider_plan_reference)
      || !payment.amountMinor || payment.currency !== "GBP" || (!payment.chargeDate && !payment.createdAt)) return { ok: false as const, error: "No unique pending payment matches this account and external arrangement. No records were changed." };
    const { data, error } = await admin.rpc("club_register_gocardless_pending_payment", {
      p_actor_user_id: user.id, p_organisation_id: input.organisationId, p_arrangement_id: input.arrangementId, p_account_key: input.account,
      p_provider_payment_reference: payment.id, p_provider_status: payment.status, p_amount_minor: payment.amountMinor,
      p_currency: payment.currency, p_charge_date: payment.chargeDate,
      p_provider_created_at: payment.createdAt, p_reason: reason,
    });
    if (error || !data) return { ok: false as const, error: "The audited pending payment was not recorded. No collection was created." };
    return { ok: true as const, alreadyRegistered: Boolean((data as { already_registered?: boolean }).already_registered) };
  } catch {
    return { ok: false as const, error: "Provider verification failed. No records were changed." };
  }
}

/** Bind an existing, exact-reference R12 billing arrangement to its verified
 * GoCardless account. This never creates an arrangement, obligation or payment. */
export async function linkVerifiedGoCardlessArrangement(input: {
  organisationId: string;
  account: GoCardlessAccountKey;
  arrangementId: string;
  providerMandateId: string;
  reason: string;
}) {
  const client = await serverSupabase();
  const { data: { user } } = await client.auth.getUser();
  if (!user) return { ok: false as const, error: "Sign in with an authorised Club management account." };
  const context = await resolveClubOrganisationContext(client, user.id, input.organisationId);
  if (!context || context.organisation.slug !== "madhouse-gym" || !["owner", "gym_admin"].includes(context.role)) {
    return { ok: false as const, error: "Only Madhouse owners and authorised managers can link a verified arrangement." };
  }
  const reason = input.reason.trim();
  if (!reason || reason.length < 10 || reason.length > 500) return { ok: false as const, error: "Enter a brief verification reason (10–500 characters)." };
  if (!/^[0-9a-f-]{36}$/i.test(input.arrangementId) || !/^MD[A-Za-z0-9_-]+$/.test(input.providerMandateId)) {
    return { ok: false as const, error: "The selected provider reference is invalid." };
  }

  try {
    const admin = adminSupabase();
    const [arrangementResult, ...snapshots] = await Promise.all([
      admin.from("club_membership_billing_arrangements")
        .select("id,organisation_id,membership_id,user_id,customer_id,provider_account_key,provider_type,provider_customer_reference,provider_subscription_reference")
        .eq("id", input.arrangementId).eq("organisation_id", input.organisationId).maybeSingle(),
      ...(["carlton", "rotherham"] as const).map(account => retrieveGoCardlessAccountResources(account)),
    ]);
    const arrangement = arrangementResult.data;
    if (arrangementResult.error || !arrangement || arrangement.provider_type !== "gocardless"
      || !arrangement.customer_id || !arrangement.provider_customer_reference
      || arrangement.provider_subscription_reference !== input.providerMandateId
      || (arrangement.provider_account_key !== null && arrangement.provider_account_key !== input.account)) {
      return { ok: false as const, error: "The R12 arrangement no longer matches this exact provider reference. Refresh the comparison; no records were changed." };
    }
    const customerId = arrangement.provider_customer_reference;
    const accountSnapshot = snapshots.find(snapshot => snapshot.account === input.account);
    const otherSnapshot = snapshots.find(snapshot => snapshot.account !== input.account);
    const mandateMatches = accountSnapshot?.resources.mandates.filter(row => row.id === input.providerMandateId) ?? [];
    const customerMatches = accountSnapshot?.resources.customers.filter(row => row.id === customerId) ?? [];
    const linkedSubscriptions = accountSnapshot?.resources.subscriptions.filter(row => row.mandateId === input.providerMandateId && row.customerId === customerId) ?? [];
    const crossAccountCollision = otherSnapshot?.resources.mandates.some(row => row.id === input.providerMandateId)
      || otherSnapshot?.resources.customers.some(row => row.id === customerId)
      || otherSnapshot?.resources.subscriptions.some(row => row.mandateId === input.providerMandateId || row.customerId === customerId);
    if (mandateMatches.length !== 1 || customerMatches.length !== 1 || linkedSubscriptions.length !== 1 || crossAccountCollision
      || mandateMatches[0].customerId !== customerId || mandateMatches[0].status !== "active" || linkedSubscriptions[0].status !== "active") {
      return { ok: false as const, error: "The live provider records are not a unique active customer, mandate and subscription set in this account. No records were changed." };
    }

    const [holderResult, customerIdentityResult] = await Promise.all([
      admin.from("club_membership_holders").select("user_id").eq("membership_id", arrangement.membership_id).eq("user_id", arrangement.user_id).maybeSingle(),
      admin.from("club_customers").select("id,user_id").eq("id", arrangement.customer_id).eq("organisation_id", input.organisationId).maybeSingle(),
    ]);
    if (holderResult.error || customerIdentityResult.error || !holderResult.data
      || customerIdentityResult.data?.user_id !== arrangement.user_id) {
      return { ok: false as const, error: "The R12 customer, membership holder and billing identity do not agree. Send this record for manual review." };
    }

    const { data, error } = await admin.rpc("club_link_verified_gocardless_arrangement", {
      p_actor_user_id: user.id,
      p_organisation_id: input.organisationId,
      p_arrangement_id: input.arrangementId,
      p_account_key: input.account,
      p_provider_customer_reference: customerId,
      p_provider_mandate_reference: input.providerMandateId,
      p_provider_status: mandateMatches[0].status,
      p_reason: reason,
    });
    if (error || !data) return { ok: false as const, error: "The audited account link was not saved. Refresh the comparison or ask an owner to review it." };
    return { ok: true as const, alreadyLinked: !!(data as { already_linked?: boolean }).already_linked };
  } catch {
    return { ok: false as const, error: "GoCardless could not be checked safely. No records were changed." };
  }
}
