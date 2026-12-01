"use server";

import { adminSupabase } from "@/lib/supabase-admin";
import { serverSupabase } from "@/lib/supabase-server";
import { resolveClubOrganisationContext } from "@/lib/club-server-context";
import { MADHOUSE_ORGANISATION_ID } from "@/lib/stripe-live-test";
import { classifyGoCardlessMatches, readGoCardlessAccountConfig, retrieveGoCardlessAccountResources, type GoCardlessAccountKey, type GoCardlessLocalReference } from "@/lib/gocardless-account-reconciliation";

type AccountStatus = { account: GoCardlessAccountKey; configured: boolean; resources?: { customers: number; mandates: number; subscriptions: number; payments: number }; error?: string };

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
  const [arrangementsResult, obligationsResult, paymentsResult, ...snapshots] = await Promise.all([
    admin.from("club_membership_billing_arrangements").select("id,customer_id,membership_id,provider_account_key,provider_customer_reference,provider_subscription_reference,amount_minor,currency,next_due_at,state").eq("organisation_id", organisationId).eq("provider_type", "gocardless"),
    admin.from("club_membership_billing_obligations").select("id,arrangement_id,last_payment_reference").eq("organisation_id", organisationId).eq("provider_type", "gocardless"),
    admin.from("club_membership_billing_payments").select("obligation_id,provider_reference").eq("organisation_id", organisationId),
    ...accounts.map(account => retrieveGoCardlessAccountResources(account)),
  ]);
  if (arrangementsResult.error || obligationsResult.error || paymentsResult.error) return { ok: false as const, error: "R12 billing references could not be read. No records were changed." };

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
    },
    matches: matches.slice(0, 500),
    readOnly: true as const,
    note: "Provider records are fetched live and compared only by exact customer, mandate and payment references. No R12 data, billing state or provider resources are changed.",
  };
}
