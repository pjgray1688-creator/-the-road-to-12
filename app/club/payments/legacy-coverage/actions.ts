"use server";

import { adminSupabase } from "@/lib/supabase-admin";
import { serverSupabase } from "@/lib/supabase-server";
import { resolveClubOrganisationContext } from "@/lib/club-server-context";
import { prepareStripeFinancialImport, retrieveStripeFinancialSnapshot, type StripeSubscriptionAccount } from "@/lib/stripe-subscription-reconciliation";
import { prepareGoCardlessFinancialImport, retrieveGoCardlessAccountResources, type GoCardlessAccountKey } from "@/lib/gocardless-account-reconciliation";

type Provider = "stripe" | "gocardless";
type Account = StripeSubscriptionAccount | GoCardlessAccountKey;

async function authorisedManager(organisationId: string) {
  const client = await serverSupabase();
  const { data: { user } } = await client.auth.getUser();
  if (!user) return null;
  const context = await resolveClubOrganisationContext(client, user.id, organisationId);
  if (!context || context.organisation.slug !== "madhouse-gym" || !["owner", "gym_admin"].includes(context.role)) return null;
  return { user, admin: adminSupabase() };
}

/** Displays server-resolved candidate membership labels. IDs remain opaque UI values. */
export async function readLegacyCoverageCandidatesAction(input: {
  organisationId: string; provider: Provider; account: Account; transactionReference: string;
}) {
  if (!/^(ch_[A-Za-z0-9]+|PM[A-Za-z0-9_-]+)$/.test(input.transactionReference)
      || (input.provider === "stripe" ? !["madhouse_franchise", "madhouse_products_services"].includes(input.account)
        : !["carlton", "rotherham"].includes(input.account))) return { ok: false as const, error: "Payment reference is invalid." };
  const session = await authorisedManager(input.organisationId);
  if (!session) return { ok: false as const, error: "Authorised Madhouse management access is required." };
  const { data: payment, error } = await session.admin.from("club_provider_financial_transactions")
    .select("id").eq("organisation_id", input.organisationId).eq("provider_type", input.provider)
    .eq("provider_account_key", input.account).eq("provider_transaction_reference", input.transactionReference).maybeSingle();
  if (error || !payment?.id) return { ok: false as const, error: "Imported payment was not found." };
  const { data: review, error: reviewError } = await session.admin.from("club_membership_legacy_payment_coverage_review")
    .select("reason_code,candidate_membership_ids,review_state").eq("organisation_id", input.organisationId)
    .eq("provider_transaction_id", payment.id).maybeSingle();
  if (reviewError || !review) return { ok: false as const, error: "No open membership match review exists for this payment." };
  const ids = Array.isArray(review.candidate_membership_ids) ? review.candidate_membership_ids.filter((id): id is string => typeof id === "string") : [];
  if (!ids.length) return { ok: true as const, reason: review.reason_code, candidates: [] };
  const { data: memberships } = await session.admin.from("club_memberships")
    .select("id,product_id,status,starts_at,ends_at").eq("organisation_id", input.organisationId).in("id", ids);
  const products = await session.admin.from("club_products").select("id,name").eq("organisation_id", input.organisationId)
    .in("id", (memberships ?? []).map(row => row.product_id));
  const productNames = new Map((products.data ?? []).map(row => [row.id, row.name]));
  return { ok: true as const, reason: review.reason_code, candidates: (memberships ?? []).map(row => ({
    id: row.id, label: productNames.get(row.product_id) ?? "Membership",
    status: row.status, startsAt: row.starts_at, endsAt: row.ends_at,
  })) };
}

/** Refetches exact provider evidence server-side before the database rechecks
 * identity, cadence, amount, status, period, refund/dispute and membership. */
export async function allocateLegacyCoverageReviewAction(input: {
  organisationId: string; provider: Provider; account: Account; transactionReference: string;
  membershipId: string; reason: string;
}) {
  const reason = input.reason.trim();
  if (reason.length < 10 || reason.length > 500 || !/^[0-9a-f-]{36}$/i.test(input.membershipId)
      || !/^(ch_[A-Za-z0-9]+|PM[A-Za-z0-9_-]+)$/.test(input.transactionReference)) {
    return { ok: false as const, error: "The reviewed allocation request is invalid." };
  }
  const session = await authorisedManager(input.organisationId);
  if (!session) return { ok: false as const, error: "Authorised Madhouse management access is required." };
  const { data: payment, error } = await session.admin.from("club_provider_financial_transactions")
    .select("id").eq("organisation_id", input.organisationId).eq("provider_type", input.provider)
    .eq("provider_account_key", input.account).eq("provider_transaction_reference", input.transactionReference).maybeSingle();
  if (error || !payment?.id) return { ok: false as const, error: "Imported payment was not found." };

  let period: { coverage_start_at: string; coverage_end_at: string; evidence: Record<string, string> } | null = null;
  try {
    if (input.provider === "stripe") {
      if (!["madhouse_franchise", "madhouse_products_services"].includes(input.account)) return { ok: false as const, error: "Stripe account is invalid." };
      const snapshot = await retrieveStripeFinancialSnapshot(input.account as StripeSubscriptionAccount);
      if (snapshot.error || !snapshot.charges.complete || !snapshot.invoices?.complete) return { ok: false as const, error: "Stripe payment and invoice evidence could not be read completely." };
      const row = prepareStripeFinancialImport(snapshot).find(item => item.provider_transaction_reference === input.transactionReference)?.membership_coverage_evidence;
      if (row) period = { coverage_start_at: row.coverage_start_at, coverage_end_at: row.coverage_end_at, evidence: {
        provider_transaction_reference: input.transactionReference, provider_customer_reference: (await session.admin.from("club_provider_financial_transactions").select("provider_customer_reference").eq("id", payment.id).single()).data?.provider_customer_reference ?? "",
        invoice_reference: row.invoice_reference, subscription_reference: row.subscription_reference, billing_reason: row.billing_reason,
        amount_minor: String(row.amount_minor), currency: row.currency,
      } };
    } else {
      if (!["carlton", "rotherham"].includes(input.account)) return { ok: false as const, error: "GoCardless account is invalid." };
      const snapshot = await retrieveGoCardlessAccountResources(input.account as GoCardlessAccountKey);
      const row = prepareGoCardlessFinancialImport(input.account as GoCardlessAccountKey, snapshot.resources.payments,
        snapshot.resources.mandates, snapshot.resources.subscriptions).rows.find(item => item.provider_payment_reference === input.transactionReference);
      if (row?.membership_coverage_evidence && row.provider_customer_reference && row.provider_mandate_reference) {
        period = { coverage_start_at: row.membership_coverage_evidence.coverage_start_at,
          coverage_end_at: row.membership_coverage_evidence.coverage_end_at, evidence: {
            provider_transaction_reference: row.provider_payment_reference, provider_customer_reference: row.provider_customer_reference,
            provider_subscription_reference: row.membership_coverage_evidence.subscription_reference,
            mandate_reference: row.provider_mandate_reference, amount_minor: String(row.amount_minor), currency: row.currency,
          } };
      }
    }
  } catch {
    return { ok: false as const, error: "The provider could not reverify this payment. No membership was changed." };
  }
  if (!period) return { ok: false as const, error: "Current provider evidence does not prove an eligible recurring membership period." };
  const { data, error: allocationError } = await session.admin.rpc("club_allocate_verified_legacy_membership_payment", {
    p_actor_user_id: session.user.id, p_organisation_id: input.organisationId, p_provider_transaction_id: payment.id,
    p_membership_id: input.membershipId, p_coverage_start_at: period.coverage_start_at, p_coverage_end_at: period.coverage_end_at,
    p_provider_evidence: period.evidence, p_reason: reason,
  });
  if (allocationError) return { ok: false as const, error: "The selected membership did not pass the server's identity, billing or payment checks." };
  return { ok: true as const, result: data };
}

