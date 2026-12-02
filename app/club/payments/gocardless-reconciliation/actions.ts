"use server";

import { adminSupabase } from "@/lib/supabase-admin";
import { serverSupabase } from "@/lib/supabase-server";
import { resolveClubOrganisationContext } from "@/lib/club-server-context";
import { MADHOUSE_ORGANISATION_ID } from "@/lib/stripe-live-test";
import { classifyGoCardlessMatches, GoCardlessAccountReadError, readGoCardlessAccountConfig, retrieveGoCardlessAccountResources, type GoCardlessAccountKey, type GoCardlessLocalReference } from "@/lib/gocardless-account-reconciliation";

type AccountStatus = { account: GoCardlessAccountKey; configured: boolean; resources?: { customers: number; mandates: number; subscriptions: number; payments: number }; error?: string };
const safeSqlState = (error: unknown) => {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" && /^[0-9A-Z]{5}$/.test(code) ? code : "UNKNOWN";
};

function accountReadStatuses(accounts: GoCardlessAccountKey[], results: PromiseSettledResult<Awaited<ReturnType<typeof retrieveGoCardlessAccountResources>>>[]): AccountStatus[] {
  return accounts.map((account, index) => {
    const result = results[index];
    if (result?.status === "fulfilled") {
      return { account, configured: true, resources: Object.fromEntries(Object.entries(result.value.resources).map(([key, values]) => [key, values.length])) as AccountStatus["resources"] };
    }
    const failures = result?.status === "rejected" && result.reason instanceof GoCardlessAccountReadError ? result.reason.failures : [];
    return { account, configured: true, error: failures.length
      ? failures.map(item => item.reason === "http" ? `${item.resource}: HTTP ${item.status ?? "unknown"}` : `${item.resource}: ${item.reason === "invalid_response" ? "invalid provider response" : "request failed"}`).join(", ")
      : "Provider account read failed." };
  });
}

export async function readGoCardlessReconciliationAction(organisationId: string) {
  const client = await serverSupabase();
  const { data: { user } } = await client.auth.getUser();
  if (!user) return { ok: false as const, error: "Sign in with an authorised Club management account." };
  const context = await resolveClubOrganisationContext(client, user.id, organisationId);
  if (!context || organisationId !== MADHOUSE_ORGANISATION_ID || !["owner", "gym_admin"].includes(context.role)) {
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
  const [arrangementsResult, obligationsResult, paymentsResult, snapshotResults] = await Promise.all([
    admin.from("club_membership_billing_arrangements").select("id,customer_id,membership_id,provider_account_key,provider_customer_reference,provider_subscription_reference,amount_minor,currency,next_due_at,state").eq("organisation_id", organisationId).eq("provider_type", "gocardless"),
    admin.from("club_membership_billing_obligations").select("id,arrangement_id,last_payment_reference").eq("organisation_id", organisationId).eq("provider_type", "gocardless"),
    admin.from("club_membership_billing_payments").select("obligation_id,provider_reference").eq("organisation_id", organisationId),
    Promise.allSettled(accounts.map(account => retrieveGoCardlessAccountResources(account))),
  ]);
  const accountStatuses = accountReadStatuses(accounts, snapshotResults);
  const failedBillingRead = [
    ["arrangements", arrangementsResult.error],
    ["obligations", obligationsResult.error],
    ["payments", paymentsResult.error],
  ].find(([, error]) => !!error);
  if (failedBillingRead) {
    const [stage, error] = failedBillingRead;
    console.error("GoCardless reconciliation billing read failed", { stage, code: safeSqlState(error) });
    return { ok: false as const, error: `R12 billing records could not be read (${stage}). No records were changed.`, accounts: accountStatuses };
  }
  const accountReadErrors = snapshotResults.flatMap((result, index) => result.status === "rejected" ? [{
    account: accounts[index],
    failures: result.reason instanceof GoCardlessAccountReadError ? result.reason.failures : [],
  }] : []);
  if (accountReadErrors.length) {
    return { ok: false as const, error: "At least one GoCardless account rejected or failed a read request. Matching is paused until both accounts can be read; no records were changed.", accounts: accountStatuses };
  }
  const snapshots = snapshotResults.flatMap(result => result.status === "fulfilled" ? [result.value] : []);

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
    providerPaymentReferences: [...(paymentReferencesByArrangement.get(row.id) ?? [])],
    amountMinor: row.amount_minor,
    currency: row.currency,
    nextDueAt: row.next_due_at,
    state: row.state,
  }));
  const matches = classifyGoCardlessMatches(snapshots, local);
  const accountSummaries: AccountStatus[] = snapshots.map(snapshot => ({
    account: snapshot.account,
    configured: true,
    resources: Object.fromEntries(Object.entries(snapshot.resources).map(([key, values]) => [key, values.length])) as AccountStatus["resources"],
  }));
  return {
    ok: true as const,
    accounts: accountSummaries,
    localArrangementCount: local.length,
    classificationCounts: {
      matched: matches.filter(row => row.classification === "matched").length,
      unmatched: matches.filter(row => row.classification === "unmatched").length,
      ambiguous: matches.filter(row => row.classification === "ambiguous").length,
      needsAccountLink: matches.filter(row => row.classification === "needs_account_link").length,
    },
    matches: matches.slice(0, 500),
    previewOnly: true as const,
    note: "Provider records are fetched live and compared only by exact customer, mandate and payment references. No membership, payment or provider resource is changed by this preview.",
  };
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
  if (!context || input.organisationId !== MADHOUSE_ORGANISATION_ID || !["owner", "gym_admin"].includes(context.role)) {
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
