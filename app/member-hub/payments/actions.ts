"use server";

import { serverSupabase } from "@/lib/supabase-server";
import { adminSupabase } from "@/lib/supabase-admin";
import { notificationConfig } from "@/lib/notification-provider";
import { readStripeMerchantConfig } from "@/lib/stripe-merchant";
import { createExistingMembershipObligationCheckout } from "@/lib/stripe-join-provider";

type Result = { ok: true; url: string } | { ok: false; error: string };
const record = (value: unknown): Record<string, unknown> | null => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;

export async function payMembershipObligationAction(input: { organisationId: string; obligationId: string; requestId: string }): Promise<Result> {
  if (process.env.R12_EXISTING_MEMBER_STRIPE_PAYMENTS_ENABLED !== "true") return { ok: false, error: "Online recovery payments are temporarily unavailable. Contact Madhouse if a payment is already due." };
  if (![input.organisationId, input.obligationId, input.requestId].every(value => /^[0-9a-f-]{36}$/i.test(value))) return { ok: false, error: "This payment request could not be verified." };
  try {
    const client = await serverSupabase();
    const { data: { user } } = await client.auth.getUser();
    if (!user) return { ok: false, error: "Sign in to pay this membership obligation." };
    const stagedResult = await client.rpc("club_prepare_my_madhouse_obligation_checkout", { p_organisation_id: input.organisationId, p_obligation_id: input.obligationId, p_idempotency_key: input.requestId });
    if (stagedResult.error) return { ok: false, error: "A payment is already processing, this obligation has been settled, or it needs staff review." };
    const flow = record(stagedResult.data);
    if (!flow || typeof flow.flow_id !== "string" || typeof flow.customer_id !== "string" || typeof flow.membership_id !== "string" || typeof flow.obligation_id !== "string") return { ok: false, error: "The outstanding payment could not be verified." };
    const amountMinor = Number(flow.amount_minor); const currency = typeof flow.currency === "string" ? flow.currency.toUpperCase() : "";
    if (!Number.isSafeInteger(amountMinor) || amountMinor < 1 || !/^[A-Z]{3}$/.test(currency)) return { ok: false, error: "The outstanding amount is unavailable. No payment was started." };
    const origin = notificationConfig().appBaseUrl;
    const session = await createExistingMembershipObligationCheckout({ checkoutId: flow.flow_id, memberId: flow.customer_id, membershipId: flow.membership_id, obligationId: flow.obligation_id, stripeCustomerId: typeof flow.stripe_customer_id === "string" ? flow.stripe_customer_id : null, customerEmail: typeof flow.customer_email === "string" ? flow.customer_email : null, amountMinor, currency, description: "Madhouse membership payment", successUrl: `${origin}/member-hub/profile?payment=recovery-pending`, cancelUrl: `${origin}/member-hub/profile?payment=recovery-cancelled` });
    if (!session.url || new URL(session.url).origin !== "https://checkout.stripe.com") return { ok: false, error: "Stripe did not provide a trusted secure checkout link." };
    const config = readStripeMerchantConfig("madhouse_franchise");
    const stored = await adminSupabase().rpc("club_store_existing_member_stripe_resource", { p_flow_id: flow.flow_id, p_stripe_account_id: config.accountId, p_checkout_session_id: session.id, p_checkout_url: session.url, p_customer_id: session.customer, p_payment_intent_id: session.payment_intent });
    if (stored.error) return { ok: false, error: "The checkout could not be safely recorded. Do not retry; contact Madhouse for review." };
    return { ok: true, url: session.url };
  } catch {
    return { ok: false, error: "The payment could not be started. No membership or access was changed." };
  }
}
