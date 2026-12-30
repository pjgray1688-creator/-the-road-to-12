"use server";

import { revalidatePath } from "next/cache";
import { resolveClubOperationalContext } from "@/lib/club-server-context";
import { serverSupabase } from "@/lib/supabase-server";
import { adminSupabase } from "@/lib/supabase-admin";
import { notificationConfig } from "@/lib/notification-provider";
import { membershipPaidThroughDateInput, todayClubDateInput } from "@/lib/club-date-display";
import { cancelGoCardlessMandate } from "@/lib/gocardless-join-provider";
import { readStripeMerchantConfig } from "@/lib/stripe-merchant";
import { createExistingMemberStripeCustomer, createExistingMemberStripeSetupSession, createExistingMembershipObligationCheckout, createExistingMemberStripeSubscription, replaceExistingMemberStripeSubscriptionPaymentMethod, scheduleExistingMemberStripeSubscriptionCancellation, reverseExistingMemberStripeSubscriptionCancellation } from "@/lib/stripe-join-provider";

type Result = { ok: true; url?: string; flowId?: string; message?: string } | { ok: false; error: string };
const enabled = () => process.env.R12_EXISTING_MEMBER_STRIPE_PAYMENTS_ENABLED === "true";

async function manager(input: { organisationId: string }) {
  const client = await serverSupabase(); const { data: { user } } = await client.auth.getUser();
  if (!user) return null;
  const context = await resolveClubOperationalContext(client, user.id, input.organisationId);
  if (!context || context.organisation.slug !== "madhouse-gym" || !["owner", "gym_admin"].includes(context.role)
    || !(await context.repository.hasCapability(context.organisation.id, user.id, "memberships.manage"))) return null;
  return { client, context, user };
}
async function memberOrManager(input: { organisationId: string; membershipId: string; customerId: string }) {
  const staff = await manager(input);
  if (staff) return staff;
  const client = await serverSupabase(); const { data: { user } } = await client.auth.getUser();
  if (!user) return null;
  const context = await resolveClubOperationalContext(client, user.id, input.organisationId);
  if (!context || context.organisation.slug !== "madhouse-gym" || context.role !== "member") return null;
  return { client, context, user };
}
function record(value: unknown): Record<string, unknown> | null { return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null; }
const safeError = () => "The existing-member Stripe action could not be completed. No membership or access was changed.";

async function prepareVerifiedStripeCustomer(auth: NonNullable<Awaited<ReturnType<typeof manager>>>, customerId: string, result: Record<string, unknown>) {
  let stripeCustomerId = typeof result.stripe_customer_id === "string" ? result.stripe_customer_id : "";
  if (stripeCustomerId) return stripeCustomerId;
  let displayName = typeof result.customer_name === "string" ? result.customer_name : "Madhouse member";
  let email = typeof result.customer_email === "string" ? result.customer_email : "";
  if (auth.context.role !== "member" && !email) {
    const customers = await auth.context.repository.listCustomers(auth.context.organisation.id);
    const profile = customers.find(item => item.id === customerId);
    displayName = profile?.displayName ?? displayName;
    email = profile?.email ?? "";
  }
  if (!email) throw new Error("A verified Stripe customer or current member email is required.");
  const stripeCustomer = await createExistingMemberStripeCustomer({ customerId, displayName, email });
  const linked = auth.context.role === "member"
    ? await adminSupabase().rpc("club_link_my_madhouse_stripe_customer", {
      p_actor_user_id: auth.user.id, p_organisation_id: auth.context.organisation.id, p_customer_id: customerId, p_flow_id: typeof result.flow_id === "string" ? result.flow_id : "",
      p_provider_customer_reference: stripeCustomer.id,
    })
    : await adminSupabase().rpc("club_link_verified_stripe_customer", {
      p_actor_user_id: auth.user.id, p_organisation_id: auth.context.organisation.id, p_account_key: "madhouse_franchise",
      p_provider_customer_reference: stripeCustomer.id, p_customer_id: customerId, p_match_basis: "corroborated_identity",
      p_reason: "New Stripe customer created from this verified R12 member profile for payment setup.",
    });
  if (linked.error) throw new Error("The newly created Stripe customer could not be linked to the verified member record.");
  return stripeCustomer.id;
}

export async function createExistingMemberCardSetupAction(input: { organisationId: string; membershipId: string; customerId: string; idempotencyKey: string; confirmBillingTerms: boolean }): Promise<Result> {
  let stage = "configuration";
  try {
    // SetupIntent only stores a consented payment method. It does not create a
    // subscription or collect the first payment; collection activation stays gated.
    stage = "staff_authorization";
    const auth = await memberOrManager(input); if (!auth) return { ok: false, error: "Sign in as the member or an authorised Madhouse manager." };
    if (!/^[0-9a-f-]{36}$/i.test(input.membershipId) || !/^[0-9a-f-]{36}$/i.test(input.customerId) || !/^[0-9a-f-]{36}$/i.test(input.idempotencyKey) || input.confirmBillingTerms !== true) return { ok: false, error: "Confirm the displayed membership amount, billing frequency and next collection date before creating a link." };
    stage = "setup_flow_rpc";
    const setupFunction = auth.context.role === "member" ? "club_prepare_my_madhouse_stripe_card_setup" : "club_prepare_existing_member_stripe_card_setup";
    const staged = await auth.client.rpc(setupFunction, { p_organisation_id: input.organisationId, p_membership_id: input.membershipId, p_customer_id: input.customerId, p_idempotency_key: input.idempotencyKey });
    if (staged.error) return { ok: false, error: auth.context.role === "member" ? "Your active recurring membership payment arrangement could not be verified, or another provider is still in control. Contact Madhouse staff before changing it." : "An existing active membership and its current billing arrangement are required." };
    const flow = record(staged.data); if (!flow || typeof flow.flow_id !== "string") return { ok: false, error: safeError() };
    if (flow.state === "pending" && typeof flow.checkout_url === "string") {
      let existingOrigin = "";
      try { existingOrigin = new URL(flow.checkout_url).origin; } catch { return { ok: false, error: "The saved Stripe setup link is invalid. Ask Madhouse staff to create a fresh link." }; }
      if (existingOrigin !== "https://checkout.stripe.com") return { ok: false, error: "The saved Stripe setup link is untrusted and was not opened." };
      return { ok: true, url: flow.checkout_url, flowId: flow.flow_id, message: "Continue the existing secure setup. No payment is taken during card setup." };
    }
    if (flow.state === "method_authorized") return { ok: true, flowId: flow.flow_id, message: "Stripe has securely confirmed your card. Use the separate authorisation button to schedule future payments; nothing is charged by card setup." };
    if (flow.state === "subscription_pending") return { ok: true, flowId: flow.flow_id, message: "Stripe is already confirming the future recurring arrangement. No payment is taken today." };
    stage = "verified_customer_resolution";
    const customerId = await prepareVerifiedStripeCustomer(auth, input.customerId, flow);
    const origin = notificationConfig().appBaseUrl;
    const amountMinor = Number(flow.amount_minor);
    const currency = typeof flow.currency === "string" ? flow.currency.toUpperCase() : "";
    const frequency = flow.frequency;
    const nextDueAt = typeof flow.next_due_at === "string" ? flow.next_due_at : "";
    if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0 || !["weekly", "monthly", "quarterly", "annual"].includes(String(frequency)) || !nextDueAt) return { ok: false, error: "Current agreed billing terms are unavailable; no setup link was created." };
    stage = "stripe_setup_checkout";
    const memberReturn = auth.context.role === "member";
    const successUrl = memberReturn ? `${origin}/member-hub/profile?payment_setup=complete` : `${origin}/club/payment-setup/complete?flow=${encodeURIComponent(flow.flow_id)}`;
    const cancelUrl = memberReturn ? `${origin}/member-hub/profile?payment_setup=cancelled` : `${origin}/club/payment-setup/cancelled?flow=${encodeURIComponent(flow.flow_id)}`;
    const session = await createExistingMemberStripeSetupSession({ setupId: flow.flow_id, memberId: input.customerId, membershipId: input.membershipId, stripeCustomerId: customerId, amountMinor, currency, frequency: frequency as "weekly" | "monthly" | "quarterly" | "annual", nextDueAt, successUrl, cancelUrl });
    if (!session.url) return { ok: false, error: "Stripe did not return a secure card setup link." };
    let stripeCheckoutOrigin: string;
    try { stripeCheckoutOrigin = new URL(session.url).origin; } catch { return { ok: false, error: "Stripe returned an invalid card setup link." }; }
    if (stripeCheckoutOrigin !== "https://checkout.stripe.com") return { ok: false, error: "Stripe returned an untrusted card setup link." };
    const config = readStripeMerchantConfig("madhouse_franchise");
    stage = "stripe_resource_store_rpc";
    const stored = await adminSupabase().rpc("club_store_existing_member_stripe_resource", { p_flow_id: flow.flow_id, p_stripe_account_id: config.accountId, p_checkout_session_id: session.id, p_checkout_url: session.url, p_customer_id: customerId, p_setup_intent_id: session.setup_intent ?? null });
    if (stored.error) return { ok: false, error: "The secure card setup link could not be recorded. Do not send or reuse it; ask an administrator to review the member payment history." };
    stage = "profile_revalidation";
    revalidatePath(`/club/members/${encodeURIComponent(input.customerId)}`);
    revalidatePath("/member-hub/profile");
    return { ok: true, url: session.url, flowId: flow.flow_id, message: "Card setup link created. This authorises a card only; it does not start recurring billing." };
  } catch (error) {
    const source = error && typeof error === "object" ? error as { name?: unknown; code?: unknown; safe?: { status?: unknown; code?: unknown; type?: unknown; parameter?: unknown; missingPermission?: unknown } } : {};
    console.error("[club.existing_member_stripe_setup] failed", {
      stage,
      errorName: typeof source.name === "string" ? source.name : "Error",
      supabaseCode: typeof source.code === "string" && /^[A-Z0-9]{2,8}$/.test(source.code) ? source.code : undefined,
      stripeStatus: Number.isInteger(source.safe?.status) ? source.safe?.status : undefined,
      stripeCode: typeof source.safe?.code === "string" ? source.safe.code : undefined,
      stripeType: typeof source.safe?.type === "string" ? source.safe.type : undefined,
      stripeParameter: typeof source.safe?.parameter === "string" ? source.safe.parameter : undefined,
      stripeMissingPermission: typeof source.safe?.missingPermission === "string" ? source.safe.missingPermission : undefined,
    });
    return { ok: false, error: safeError() };
  }
}

export async function createExistingMemberObligationPaymentLinkAction(input: { organisationId: string; membershipId: string; customerId: string; obligationId: string; collectionClearEvidence: string; idempotencyKey: string }): Promise<Result> {
  try {
    if (!enabled()) return { ok: false, error: "Existing-member Stripe payments are disabled until isolated release checks are approved." };
    const auth = await manager(input); if (!auth || !(await auth.context.repository.hasCapability(input.organisationId, auth.user.id, "payments.take"))) return { ok: false, error: "Authorised membership payment access is required." };
    if (!/^[0-9a-f-]{36}$/i.test(input.membershipId) || !/^[0-9a-f-]{36}$/i.test(input.customerId) || !/^[0-9a-f-]{36}$/i.test(input.obligationId) || !/^[0-9a-f-]{36}$/i.test(input.idempotencyKey) || input.collectionClearEvidence.trim().length < 10) return { ok: false, error: "Confirm the member obligation and record how overlapping external collection was checked." };
    const staged = await auth.client.rpc("club_prepare_existing_member_obligation_checkout", { p_organisation_id: input.organisationId, p_membership_id: input.membershipId, p_customer_id: input.customerId, p_obligation_id: input.obligationId, p_collection_clear_evidence: input.collectionClearEvidence.trim(), p_idempotency_key: input.idempotencyKey });
    if (staged.error) return { ok: false, error: "The obligation is not available for a one-off payment or an external collection may still be pending." };
    const flow = record(staged.data); if (!flow || typeof flow.flow_id !== "string") return { ok: false, error: safeError() };
    const stripeCustomerId = typeof flow.stripe_customer_id === "string" ? flow.stripe_customer_id : null;
    const session = await createExistingMembershipObligationCheckout({ checkoutId: flow.flow_id, memberId: input.customerId, membershipId: input.membershipId, obligationId: input.obligationId, stripeCustomerId, customerEmail: typeof flow.customer_email === "string" ? flow.customer_email : null, amountMinor: Number(flow.amount_minor), currency: String(flow.currency), description: String(flow.description ?? "Madhouse membership payment"), successUrl: `${notificationConfig().appBaseUrl}/club/payment-setup/complete?flow=${encodeURIComponent(flow.flow_id)}`, cancelUrl: `${notificationConfig().appBaseUrl}/club/payment-setup/cancelled?flow=${encodeURIComponent(flow.flow_id)}` });
    if (!session.url) return { ok: false, error: "Stripe did not return a secure one-off payment link." };
    const config = readStripeMerchantConfig("madhouse_franchise");
    const stored = await adminSupabase().rpc("club_store_existing_member_stripe_resource", { p_flow_id: flow.flow_id, p_stripe_account_id: config.accountId, p_checkout_session_id: session.id, p_checkout_url: session.url, p_customer_id: session.customer, p_payment_intent_id: session.payment_intent });
    if (stored.error) return { ok: false, error: "The payment link could not be recorded. No membership or access was changed." };
    return { ok: true, url: session.url, flowId: flow.flow_id, message: "One-off obligation payment link created. A signed Stripe confirmation is required before recording payment." };
  } catch { return { ok: false, error: safeError() }; }
}

export async function activateExistingMemberStripeRecurringAction(input: { organisationId: string; flowId: string; collectionStopEvidence: string; syntheticTest?: boolean }): Promise<Result> {
  try {
    if (!enabled()) return { ok: false, error: "Existing-member Stripe activation is disabled until isolated release checks are approved." };
    const auth = await manager(input); if (!auth) return { ok: false, error: "Authorised Madhouse management access is required." };
    if (!/^[0-9a-f-]{36}$/i.test(input.flowId) || input.collectionStopEvidence.trim().length < 10) return { ok: false, error: "Record evidence that the prior collection arrangement has stopped and its cutoff is confirmed." };
    if (input.syntheticTest) {
      const syntheticEvidence = "SYNTHETIC ACCEPTANCE ONLY — isolated Launch Testing fixture; no external collection exists, no genuine Club Manager evidence is represented, and no payment was submitted.";
      if (process.env.VERCEL_ENV !== "preview" || input.organisationId !== "59a3cef9-13ce-4ce3-b231-8011d3c678d4" || input.collectionStopEvidence !== syntheticEvidence) return { ok: false, error: "Synthetic handover evidence is restricted to the isolated Launch Testing fixture." };
      const recorded = await auth.client.rpc("club_record_isolated_synthetic_member_collection_handover", { p_organisation_id: input.organisationId, p_flow_id: input.flowId, p_evidence: syntheticEvidence });
      if (recorded.error) return { ok: false, error: "The isolated synthetic handover record could not be validated. Recurring activation remains blocked." };
    }
    const staged = await auth.client.rpc("club_prepare_existing_member_stripe_subscription_activation", { p_organisation_id: input.organisationId, p_flow_id: input.flowId, p_collection_stop_evidence: input.collectionStopEvidence.trim() });
    if (staged.error) return { ok: false, error: "Recurring activation is blocked until the member card and external collection handover are verified." };
    const flow = record(staged.data); if (!flow || typeof flow.flow_id !== "string") return { ok: false, error: safeError() };
    if (typeof flow.stripe_checkout_session_id !== "string" || typeof flow.checkout_url !== "string") return { ok: false, error: "The member's verified setup session could not be matched. No recurring agreement was requested." };
    const session = await createExistingMemberStripeSubscription({ setupId: flow.flow_id, memberId: String(flow.customer_id), membershipId: String(flow.membership_id), stripeCustomerId: String(flow.stripe_customer_id), paymentMethodId: String(flow.stripe_payment_method_id), amountMinor: Number(flow.amount_minor), currency: String(flow.currency), frequency: flow.frequency as "weekly" | "monthly" | "quarterly" | "annual", nextDueAt: String(flow.next_due_at) });
    const config = readStripeMerchantConfig("madhouse_franchise");
    const stored = await adminSupabase().rpc("club_store_existing_member_stripe_resource", { p_flow_id: flow.flow_id, p_stripe_account_id: config.accountId, p_checkout_session_id: flow.stripe_checkout_session_id, p_checkout_url: flow.checkout_url, p_customer_id: session.customer, p_subscription_id: session.id });
    if (stored.error) return { ok: false, error: "Stripe created a recurring resource, but R12 could not record it. Stop and escalate before retrying." };
    return { ok: true, flowId: flow.flow_id, message: "Recurring billing was requested for the existing agreed terms. Access and membership were not changed; the signed Stripe event must confirm activation." };
  } catch { return { ok: false, error: safeError() }; }
}

export async function replaceExistingMemberStripePaymentMethodAction(input: { organisationId: string; flowId: string }): Promise<Result> {
  let stage = "staff_authorization";
  try {
    // The RPC only permits replacing the card on an already active R12-owned
    // Franchise subscription. Updating the default method does not collect.
    const auth = await memberOrManager({ organisationId: input.organisationId, membershipId: "", customerId: "" }); if (!auth) return { ok: false, error: "Sign in as the member or an authorised Madhouse manager." };
    if (!/^[0-9a-f-]{36}$/i.test(input.flowId)) return { ok: false, error: "The saved card authorisation could not be matched." };
    stage = "replacement_preflight";
    const prepareFunction = auth.context.role === "member" ? "club_prepare_my_madhouse_stripe_payment_method_replacement" : "club_prepare_existing_member_stripe_payment_method_replacement";
    const prepared = await auth.client.rpc(prepareFunction, { p_organisation_id: auth.context.organisation.id, p_flow_id: input.flowId });
    if (prepared.error) return { ok: false, error: "A card can only replace the payment method on an active R12-managed Stripe subscription." };
    const context = record(prepared.data);
    if (!context || typeof context.stripe_subscription_id !== "string" || typeof context.stripe_payment_method_id !== "string") return { ok: false, error: safeError() };
    stage = "stripe_payment_method_replace";
    const updated = await replaceExistingMemberStripeSubscriptionPaymentMethod({ subscriptionId: context.stripe_subscription_id, paymentMethodId: context.stripe_payment_method_id, flowId: input.flowId });
    const observedPaymentMethod = typeof updated.default_payment_method === "string" ? updated.default_payment_method : updated.default_payment_method?.id;
    if (updated.id !== context.stripe_subscription_id || updated.customer !== context.stripe_customer_id || observedPaymentMethod !== context.stripe_payment_method_id) return { ok: false, error: "Stripe did not confirm the new default card. The current recurring arrangement was left unchanged." };
    stage = "replacement_record";
    const confirmFunction = auth.context.role === "member" ? "club_confirm_my_madhouse_stripe_payment_method_replacement" : "club_confirm_existing_member_stripe_payment_method_replacement";
    const saved = await auth.client.rpc(confirmFunction, { p_organisation_id: auth.context.organisation.id, p_flow_id: input.flowId, p_stripe_subscription_id: updated.id });
    if (saved.error) return { ok: false, error: "Stripe confirmed the new card, but R12 could not finish recording the replacement. Retry this same action; no collection was started." };
    revalidatePath(`/club/members`);
    return { ok: true, flowId: input.flowId, message: "The saved card now applies to this existing Stripe arrangement. No collection was started." };
  } catch (error) {
    const source = error && typeof error === "object" ? error as { name?: unknown; code?: unknown; safe?: { status?: unknown; code?: unknown; type?: unknown; parameter?: unknown } } : {};
    console.error("[club.existing_member_stripe_card_replacement] failed", { stage, errorName: typeof source.name === "string" ? source.name : "Error", supabaseCode: typeof source.code === "string" && /^[A-Z0-9]{2,8}$/.test(source.code) ? source.code : undefined, stripeStatus: Number.isInteger(source.safe?.status) ? source.safe?.status : undefined, stripeCode: typeof source.safe?.code === "string" ? source.safe.code : undefined, stripeType: typeof source.safe?.type === "string" ? source.safe.type : undefined, stripeParameter: typeof source.safe?.parameter === "string" ? source.safe.parameter : undefined });
    return { ok: false, error: safeError() };
  }
}

export async function activateMyExistingMemberStripeRecurringAction(input: { organisationId: string; flowId: string }): Promise<Result> {
  let stage = "member_authorization";
  try {
    if (!enabled()) return { ok: false, error: "Recurring card setup is not enabled for this release yet." };
    const auth = await memberOrManager({ organisationId: input.organisationId, membershipId: "", customerId: "" });
    if (!auth || auth.context.role !== "member") return { ok: false, error: "Sign in to authorise your own membership payments." };
    if (!/^[0-9a-f-]{36}$/i.test(input.flowId)) return { ok: false, error: "The authorised card setup could not be matched." };
    stage = "member_recurring_preflight";
    const prepared = await auth.client.rpc("club_prepare_my_madhouse_stripe_subscription_activation", { p_organisation_id: auth.context.organisation.id, p_flow_id: input.flowId });
    if (prepared.error) return { ok: false, error: "Recurring payments cannot start while another provider or an unresolved payment is in control." };
    const flow = record(prepared.data);
    if (!flow || typeof flow.flow_id !== "string" || typeof flow.stripe_customer_id !== "string" || typeof flow.stripe_payment_method_id !== "string") return { ok: false, error: safeError() };
    stage = "stripe_future_subscription";
    const subscription = await createExistingMemberStripeSubscription({ setupId: flow.flow_id, memberId: String(flow.customer_id), membershipId: String(flow.membership_id), stripeCustomerId: flow.stripe_customer_id, paymentMethodId: flow.stripe_payment_method_id, amountMinor: Number(flow.amount_minor), currency: String(flow.currency), frequency: flow.frequency as "weekly" | "monthly" | "quarterly" | "annual", nextDueAt: String(flow.next_due_at) });
    const config = readStripeMerchantConfig("madhouse_franchise");
    const stored = await adminSupabase().rpc("club_store_existing_member_stripe_resource", { p_flow_id: flow.flow_id, p_stripe_account_id: config.accountId, p_checkout_session_id: flow.stripe_checkout_session_id, p_checkout_url: flow.checkout_url, p_customer_id: subscription.customer, p_subscription_id: subscription.id });
    if (stored.error) return { ok: false, error: "Stripe accepted the future recurring setup, but R12 could not store its reference. Do not retry; staff must reconcile the same flow." };
    revalidatePath("/member-hub/profile");
    revalidatePath("/club/members", "page");
    return { ok: true, flowId: flow.flow_id, message: `Stripe is preparing the first collection for ${new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", dateStyle: "medium" }).format(new Date(String(flow.next_due_at)))}. No payment was taken today; signed Stripe confirmation is still required.` };
  } catch (error) {
    const source = error && typeof error === "object" ? error as { name?: unknown; code?: unknown; safe?: { status?: unknown; code?: unknown } } : {};
    console.error("[member.existing_stripe_recurring_setup] failed", { stage, errorName: typeof source.name === "string" ? source.name : "Error", supabaseCode: typeof source.code === "string" ? source.code : undefined, stripeStatus: Number.isInteger(source.safe?.status) ? source.safe?.status : undefined, stripeCode: typeof source.safe?.code === "string" ? source.safe.code : undefined });
    return { ok: false, error: "Future recurring setup could not be confirmed. No access or paid-through date was changed." };
  }
}

export async function emailExistingMemberStripeSetupAction(input: { organisationId: string; flowId: string }): Promise<Result> {
  try {
    if (process.env.R12_EXISTING_MEMBER_STRIPE_PAYMENT_EMAILS_ENABLED !== "true") return { ok: false, error: "Payment setup email delivery is disabled until its release checks are approved." };
    const auth = await manager(input); if (!auth) return { ok: false, error: "Authorised Madhouse management access is required." };
    const { data, error } = await auth.client.rpc("club_queue_existing_member_payment_email", { p_organisation_id: input.organisationId, p_flow_id: input.flowId });
    if (error) return { ok: false, error: "The member payment link could not be queued for email." };
    const result = record(data); return result?.queued === true ? { ok: true, flowId: input.flowId, message: "Payment setup email queued. It does not activate a membership or recurring billing." } : { ok: false, error: safeError() };
  } catch { return { ok: false, error: safeError() }; }
}

export async function scheduleStripeMembershipCancellationAction(input: { organisationId: string; membershipId: string; effectiveAt: string; reason: string; idempotencyKey: string }): Promise<Result> {
  try {
    const auth = await manager(input);
    if (!auth) return { ok: false, error: "Authorised Madhouse management access is required." };
    if (!(await auth.context.repository.hasCapability(auth.context.organisation.id, auth.user.id, "memberships.assign"))) return { ok: false, error: "Membership assignment permission is required to record a cancellation." };
    if (!/^[0-9a-f-]{36}$/i.test(input.membershipId) || !/^[0-9a-f-]{36}$/i.test(input.idempotencyKey) || input.reason.trim().length < 8 || input.reason.trim().length > 500) return { ok: false, error: "Enter an effective date and a clear cancellation reason." };
    const effective = Date.parse(input.effectiveAt);
    if (!Number.isFinite(effective) || effective <= Date.now()) return { ok: false, error: "Stripe cancellation must be scheduled for a future date." };
    const { data, error } = await auth.client.rpc("club_get_membership_management_detail", { p_organisation_id: auth.context.organisation.id, p_membership_id: input.membershipId });
    const detail = record(data); const arrangement = record(detail?.billing_arrangement);
    if (error || !detail || !arrangement || arrangement.provider_type !== "stripe" || arrangement.collection_control !== "r12" || arrangement.provider_authority_state !== "active" || typeof arrangement.provider_subscription_reference !== "string") return { ok: false, error: "Only an active R12-managed Stripe subscription can be scheduled here. Legacy Club Manager and GoCardless arrangements need their own confirmed provider workflow." };
    if (typeof detail.ends_at === "string" && Number.isFinite(Date.parse(detail.ends_at)) && effective > Date.parse(detail.ends_at)) return { ok: false, error: "The cancellation date cannot extend beyond the membership’s recorded paid-through date." };
    if (arrangement.stripe_merchant_entity !== "madhouse_franchise") return { ok: false, error: "The membership Stripe merchant could not be verified; no cancellation was submitted." };
    const config = readStripeMerchantConfig("madhouse_franchise");
    if (arrangement.stripe_account_id !== config.accountId) return { ok: false, error: "The Stripe account identity does not match the recorded membership arrangement; no cancellation was submitted." };
    const updated = await scheduleExistingMemberStripeSubscriptionCancellation({ subscriptionId: arrangement.provider_subscription_reference, effectiveAt: input.effectiveAt, requestId: input.idempotencyKey });
    const observed = Number(updated.cancel_at) * 1000;
    if (updated.id !== arrangement.provider_subscription_reference || !Number.isFinite(observed) || Math.abs(observed - effective) > 1000) return { ok: false, error: "Stripe did not confirm the requested cancellation date. The R12 membership was not changed." };
    const saved = await auth.client.rpc("club_record_madhouse_stripe_cancellation", { p_organisation_id: auth.context.organisation.id, p_membership_id: input.membershipId, p_subscription_id: arrangement.provider_subscription_reference, p_stripe_account_id: arrangement.stripe_account_id, p_effective_at: input.effectiveAt, p_reason: input.reason.trim() });
    if (saved.error || record(saved.data)?.recorded !== true) {
      return { ok: false, error: "Stripe confirmed the scheduled cancellation, but R12 could not save the membership end date. Do not retry in Stripe; ask an administrator to reconcile the confirmed provider change." };
    }
    revalidatePath(`/club/members/customer/${encodeURIComponent(String(arrangement.customer_id ?? ""))}`);
    revalidatePath("/club/members", "page");
    return { ok: true, message: `Stripe confirmed cancellation for ${new Date(observed).toLocaleDateString("en-GB", { timeZone: "Europe/London" })}. Access remains available until the agreed date; no payment was taken now.` };
  } catch { return { ok: false, error: "Stripe cancellation could not be confirmed. The R12 membership was not changed." }; }
}

export async function reverseStripeMembershipCancellationAction(input: { organisationId: string; membershipId: string; idempotencyKey: string }): Promise<Result> {
  try {
    const auth = await manager(input);
    if (!auth) return { ok: false, error: "Authorised Madhouse management access is required." };
    if (!(await auth.context.repository.hasCapability(auth.context.organisation.id, auth.user.id, "memberships.assign"))) return { ok: false, error: "Membership assignment permission is required to reverse a cancellation." };
    if (!/^[0-9a-f-]{36}$/i.test(input.membershipId) || !/^[0-9a-f-]{36}$/i.test(input.idempotencyKey)) return { ok: false, error: "Refresh the member record and try again." };
    const { data, error } = await auth.client.rpc("club_get_scheduled_madhouse_stripe_cancellation", { p_organisation_id: auth.context.organisation.id, p_membership_id: input.membershipId });
    const cancellation = record(data);
    if (error || !cancellation || cancellation.available !== true) return { ok: false, error: "There is no uncompleted, provider-confirmed Stripe cancellation that can be reversed." };
    const detailResult = await auth.client.rpc("club_get_membership_management_detail", { p_organisation_id: auth.context.organisation.id, p_membership_id: input.membershipId });
    const arrangement = record(record(detailResult.data)?.billing_arrangement);
    if (detailResult.error || !arrangement || arrangement.provider_type !== "stripe" || arrangement.collection_control !== "r12" || arrangement.provider_authority_state !== "active" || arrangement.provider_subscription_reference !== cancellation.provider_subscription_reference || arrangement.stripe_account_id !== cancellation.stripe_account_id || arrangement.stripe_merchant_entity !== "madhouse_franchise") return { ok: false, error: "The current Stripe arrangement no longer matches the scheduled cancellation. No provider change was made." };
    const updated = await reverseExistingMemberStripeSubscriptionCancellation({ subscriptionId: String(cancellation.provider_subscription_reference), requestId: input.idempotencyKey });
    if (updated.id !== cancellation.provider_subscription_reference || updated.cancel_at !== null) return { ok: false, error: "Stripe did not confirm that the scheduled cancellation was removed. R12 membership dates were not changed." };
    const restored = await auth.client.rpc("club_reverse_madhouse_stripe_cancellation", { p_organisation_id: auth.context.organisation.id, p_membership_id: input.membershipId });
    if (restored.error || record(restored.data)?.reversed !== true) return { ok: false, error: "Stripe removed the cancellation, but R12 could not restore the recorded membership date. Do not retry in Stripe; ask an administrator to reconcile the confirmed provider change." };
    revalidatePath("/club/members", "page");
    revalidatePath(`/club/members/customer/${encodeURIComponent(String(arrangement.customer_id ?? ""))}`);
    return { ok: true, message: "Stripe confirmed the future cancellation was removed and R12 restored the previous membership end date." };
  } catch { return { ok: false, error: "Cancellation reversal could not be confirmed. Check the provider and membership history before retrying." }; }
}

export async function cancelGoCardlessMembershipArrangementAction(input: { organisationId: string; membershipId: string; effectiveAt: string; reason: string }): Promise<Result> {
  try {
    const auth = await manager(input);
    if (!auth) return { ok: false, error: "Authorised Madhouse management access is required." };
    if (!(await auth.context.repository.hasCapability(auth.context.organisation.id, auth.user.id, "memberships.assign"))) return { ok: false, error: "Membership assignment permission is required to record a cancellation." };
    if (input.reason.trim().length < 8 || !Number.isFinite(Date.parse(input.effectiveAt)) || membershipPaidThroughDateInput(input.effectiveAt) !== todayClubDateInput()) return { ok: false, error: "GoCardless cancellation must be confirmed for today; it cannot be scheduled for a future date in this workflow." };
    const { data, error } = await auth.client.rpc("club_get_membership_management_detail", { p_organisation_id: auth.context.organisation.id, p_membership_id: input.membershipId });
    const arrangement = record(record(data)?.billing_arrangement);
    if (error || !arrangement || arrangement.provider_type !== "gocardless" || arrangement.collection_control !== "r12" || arrangement.provider_authority_state !== "active" || typeof arrangement.provider_subscription_reference !== "string" || !["carlton", "rotherham"].includes(String(arrangement.provider_account_key))) return { ok: false, error: "Only an active R12-controlled GoCardless mandate can be cancelled here. External Club Manager collections must be cancelled there." };
    const account = arrangement.provider_account_key as "carlton" | "rotherham";
    const mandate = await cancelGoCardlessMandate(arrangement.provider_subscription_reference, undefined, account);
    if (mandate.status !== "cancelled") return { ok: false, error: "GoCardless did not confirm cancellation; the R12 membership was not changed." };
    try {
      await auth.context.repository.endMembership({ organisationId: auth.context.organisation.id, membershipId: input.membershipId, effectiveAt: input.effectiveAt, status: "cancelled", reason: input.reason.trim() });
      await auth.context.repository.appendAuditEvent({ organisationId: auth.context.organisation.id, action: "membership.gocardless_mandate_cancelled", targetType: "membership", targetId: input.membershipId, reason: input.reason.trim() });
    } catch { return { ok: false, error: "GoCardless confirmed the mandate cancellation, but R12 could not save the membership end date. Do not retry the provider action; ask an administrator to reconcile it." }; }
    revalidatePath("/club/members", "page"); revalidatePath("/member-hub/profile");
    return { ok: true, message: "GoCardless confirmed the mandate is cancelled. Membership access remains until the agreed end date; no further payments can be collected under this mandate." };
  } catch { return { ok: false, error: "GoCardless cancellation could not be confirmed. The R12 membership was not changed." }; }
}
