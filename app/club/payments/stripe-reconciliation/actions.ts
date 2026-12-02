"use server";

import { adminSupabase } from "@/lib/supabase-admin";
import { serverSupabase } from "@/lib/supabase-server";
import { resolveClubOrganisationContext } from "@/lib/club-server-context";
import { MADHOUSE_ORGANISATION_ID } from "@/lib/stripe-live-test";
import { readStripeMerchantConfig } from "@/lib/stripe-merchant";
import { retrieveStripeSubscriptionSnapshot, stripeRef, stripeSubscriptionCoveragePeriod } from "@/lib/stripe-subscription-reconciliation";

export async function readStripeMembershipReconciliationAction(organisationId: string) {
  const client = await serverSupabase();
  const { data: { user } } = await client.auth.getUser();
  if (!user) return { ok: false as const, error: "Sign in with an authorised Club management account." };
  const context = await resolveClubOrganisationContext(client, user.id, organisationId);
  if (!context || organisationId !== MADHOUSE_ORGANISATION_ID || !["owner", "gym_admin"].includes(context.role)) {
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
