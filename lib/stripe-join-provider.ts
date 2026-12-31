import { readStripeMerchantConfig, stripeMerchantRequest, verifyStripeMerchantAccount } from "./stripe-merchant";
import { assertStripeLiveCheckoutEnabled, stripeMerchantForCategory } from "./stripe-routing-policy";

export type StripeCheckoutSession = {
  id: string;
  url: string | null;
  mode: "payment" | "subscription";
  status: "open" | "complete" | "expired" | null;
  payment_status: "paid" | "unpaid" | "no_payment_required";
  amount_total: number | null;
  payment_intent: string | null;
  customer: string | null;
  subscription: string | null;
  expires_at?: number;
  metadata?: Record<string, string>;
};
export type StripeExistingMemberCheckoutSession = {
  id: string; url: string | null; mode: "setup" | "payment"; status: "open" | "complete" | "expired" | null;
  payment_status: "paid" | "unpaid" | "no_payment_required"; amount_total: number | null;
  payment_intent: string | null; setup_intent?: string | null; customer: string | null; subscription: string | null;
  metadata?: Record<string, string>;
};

export type StripeMemberPaymentMethod = {
  id: string; type: string; customer: string | null;
  card?: { brand?: string; last4?: string; exp_month?: number; exp_year?: number } | null;
};

export function buildExistingMemberSetupCheckoutBody(input: { setupId: string; memberId: string; membershipId: string; stripeCustomerId: string; amountMinor: number; currency: string; frequency: "weekly" | "monthly" | "quarterly" | "annual"; nextDueAt: string; successUrl: string; cancelUrl: string }) {
  if (!/^cus_[A-Za-z0-9]+$/.test(input.stripeCustomerId) || !input.setupId || !input.memberId || !input.membershipId
    || !Number.isSafeInteger(input.amountMinor) || input.amountMinor <= 0 || !/^[A-Z]{3}$/.test(input.currency)
    || !["weekly", "monthly", "quarterly", "annual"].includes(input.frequency) || !Number.isFinite(Date.parse(input.nextDueAt))) throw new Error("Verified current membership billing terms and Stripe customer are required");
  const nextDueEpoch = String(Math.floor(Date.parse(input.nextDueAt) / 1000));
  const expiresAt = Math.floor((Date.now() + 12 * 60 * 60 * 1000) / 1000);
  const amount = new Intl.NumberFormat("en-GB", { style: "currency", currency: input.currency }).format(input.amountMinor / 100);
  const cadence = ({ weekly: "week", monthly: "month", quarterly: "3 months", annual: "year" } as const)[input.frequency];
  const nextDue = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeZone: "Europe/London" }).format(new Date(input.nextDueAt));
  const consent = `Save card to authorise ${amount} each ${cadence}; first collection ${nextDue}. Existing membership only.`.slice(0, 120);
  return new URLSearchParams({
    mode: "setup", success_url: input.successUrl, cancel_url: input.cancelUrl,
    expires_at: String(expiresAt),
    client_reference_id: input.setupId, customer: input.stripeCustomerId,
    "payment_method_types[0]": "card",
    "consent_collection[payment_method_reuse_agreement][position]": "auto",
    "custom_text[submit][message]": consent,
    "setup_intent_data[description]": consent,
    "setup_intent_data[metadata][existing_membership_setup_id]": input.setupId,
    "setup_intent_data[metadata][member_id]": input.memberId,
    "setup_intent_data[metadata][membership_id]": input.membershipId,
    "setup_intent_data[metadata][merchant_entity]": "madhouse_franchise",
    "setup_intent_data[metadata][amount_minor]": String(input.amountMinor),
    "setup_intent_data[metadata][currency]": input.currency,
    "setup_intent_data[metadata][frequency]": input.frequency,
    "setup_intent_data[metadata][next_due_epoch]": nextDueEpoch,
    "metadata[existing_membership_setup_id]": input.setupId,
    "metadata[member_id]": input.memberId,
    "metadata[membership_id]": input.membershipId,
    "metadata[merchant_entity]": "madhouse_franchise",
  });
}

export function buildExistingMembershipObligationCheckoutBody(input: { checkoutId: string; memberId: string; membershipId: string; obligationId: string; stripeCustomerId?: string | null; customerEmail?: string | null; amountMinor: number; currency: string; description: string; successUrl: string; cancelUrl: string }) {
  if (!input.checkoutId || !input.memberId || !input.membershipId || !input.obligationId || !Number.isSafeInteger(input.amountMinor) || input.amountMinor <= 0 || !/^[A-Z]{3}$/.test(input.currency)) throw new Error("Verified unpaid membership obligation is required");
  if (input.stripeCustomerId && !/^cus_[A-Za-z0-9]+$/.test(input.stripeCustomerId)) throw new Error("Verified Stripe customer reference is invalid");
  if (!input.stripeCustomerId && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.customerEmail ?? "")) throw new Error("Member contact email is unavailable");
  const body = new URLSearchParams({
    mode: "payment", success_url: input.successUrl, cancel_url: input.cancelUrl,
    client_reference_id: input.checkoutId, "payment_method_types[0]": "card",
    "line_items[0][quantity]": "1", "line_items[0][price_data][currency]": input.currency.toLowerCase(),
    "line_items[0][price_data][unit_amount]": String(input.amountMinor),
    "line_items[0][price_data][product_data][name]": input.description.slice(0, 120),
    "metadata[existing_membership_checkout_id]": input.checkoutId,
    "metadata[member_id]": input.memberId, "metadata[membership_id]": input.membershipId,
    "metadata[obligation_id]": input.obligationId, "metadata[merchant_entity]": "madhouse_franchise",
    "payment_intent_data[metadata][existing_membership_checkout_id]": input.checkoutId,
    "payment_intent_data[metadata][member_id]": input.memberId,
    "payment_intent_data[metadata][membership_id]": input.membershipId,
    "payment_intent_data[metadata][obligation_id]": input.obligationId,
    "payment_intent_data[metadata][merchant_entity]": "madhouse_franchise",
  });
  if (input.stripeCustomerId) body.set("customer", input.stripeCustomerId);
  else { body.set("customer_email", input.customerEmail!); body.set("customer_creation", "always"); }
  return body;
}

function assertExistingMemberStripeActionEnabled() {
  if (process.env.R12_EXISTING_MEMBER_STRIPE_PAYMENTS_ENABLED !== "true") throw new Error("Existing-member Stripe actions are disabled");
}

export function createExistingMemberStripeSetupSession(input: Parameters<typeof buildExistingMemberSetupCheckoutBody>[0], fetcher?: typeof fetch) {
  const entity = stripeMerchantForCategory("gym_membership");
  const config = readStripeMerchantConfig(entity); assertStripeLiveCheckoutEnabled(entity, config.mode);
  const body = buildExistingMemberSetupCheckoutBody(input);
  return (async () => {
    await verifyStripeMerchantAccount(entity, fetcher);
    return stripeMerchantRequest<StripeExistingMemberCheckoutSession>(entity, "/checkout/sessions", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", "Idempotency-Key": `r12-existing-member-setup-${input.setupId}` }, body }, fetcher);
  })();
}

export function createExistingMemberStripeCustomer(input: { customerId: string; displayName: string; email: string }, fetcher?: typeof fetch) {
  if (!input.customerId || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.email)) throw new Error("Verified member profile contact details are required");
  const entity = stripeMerchantForCategory("gym_membership");
  const config = readStripeMerchantConfig(entity); assertStripeLiveCheckoutEnabled(entity, config.mode);
  const body = new URLSearchParams({ name: input.displayName.slice(0, 120), email: input.email, "metadata[r12_customer_id]": input.customerId, "metadata[merchant_entity]": "madhouse_franchise" });
  return (async () => {
    await verifyStripeMerchantAccount(entity, fetcher);
    return stripeMerchantRequest<{ id: string; email?: string }>(entity, "/customers", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", "Idempotency-Key": `r12-existing-member-customer-${input.customerId}` }, body }, fetcher);
  })();
}

export function retrieveExistingMemberStripePaymentMethod(paymentMethodId: string, fetcher?: typeof fetch) {
  if (!/^pm_[A-Za-z0-9]+$/.test(paymentMethodId)) throw new Error("A verified member card reference is required");
  const entity = stripeMerchantForCategory("gym_membership");
  const config = readStripeMerchantConfig(entity); assertStripeLiveCheckoutEnabled(entity, config.mode);
  return (async () => {
    await verifyStripeMerchantAccount(entity, fetcher);
    return stripeMerchantRequest<StripeMemberPaymentMethod>(entity, `/payment_methods/${encodeURIComponent(paymentMethodId)}`, {}, fetcher);
  })();
}

export function replaceExistingMemberStripeSubscriptionPaymentMethod(input: { subscriptionId: string; paymentMethodId: string; flowId: string }, fetcher?: typeof fetch) {
  if (!/^sub_[A-Za-z0-9]+$/.test(input.subscriptionId) || !/^pm_[A-Za-z0-9]+$/.test(input.paymentMethodId) || !/^[0-9a-f-]{36}$/i.test(input.flowId)) throw new Error("A verified Stripe subscription and card are required");
  const entity = stripeMerchantForCategory("gym_membership");
  const config = readStripeMerchantConfig(entity); assertStripeLiveCheckoutEnabled(entity, config.mode);
  return (async () => {
    await verifyStripeMerchantAccount(entity, fetcher);
    const body = new URLSearchParams({ default_payment_method: input.paymentMethodId });
    return stripeMerchantRequest<{ id: string; customer: string; default_payment_method: string | { id: string } | null; status: string }>(entity, `/subscriptions/${encodeURIComponent(input.subscriptionId)}`, {
      method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", "Idempotency-Key": `r12-existing-member-card-replacement-${input.flowId}` }, body,
    }, fetcher);
  })();
}

export function scheduleExistingMemberStripeSubscriptionCancellation(input: { subscriptionId: string; effectiveAt: string; requestId: string }, fetcher?: typeof fetch) {
  if (!/^sub_[A-Za-z0-9]+$/.test(input.subscriptionId) || !/^[0-9a-f-]{36}$/i.test(input.requestId)) throw new Error("A verified Stripe subscription is required");
  const timestamp = Date.parse(input.effectiveAt);
  if (!Number.isFinite(timestamp) || timestamp <= Date.now()) throw new Error("Stripe cancellation must be scheduled for a future date");
  const entity = stripeMerchantForCategory("gym_membership");
  const config = readStripeMerchantConfig(entity); assertStripeLiveCheckoutEnabled(entity, config.mode);
  return (async () => {
    await verifyStripeMerchantAccount(entity, fetcher);
    const body = new URLSearchParams({ cancel_at: String(Math.floor(timestamp / 1000)), proration_behavior: "none" });
    return stripeMerchantRequest<{ id: string; status: string; cancel_at: number | null; customer: string | { id: string } }>(entity, `/subscriptions/${encodeURIComponent(input.subscriptionId)}`, {
      method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", "Idempotency-Key": `r12-member-cancellation-${input.requestId}` }, body,
    }, fetcher);
  })();
}

/** Removes an uncompleted future cancellation. Stripe must confirm cancel_at=null
 * before the database restores the membership's pre-cancellation paid-through date. */
export function reverseExistingMemberStripeSubscriptionCancellation(input: { subscriptionId: string; requestId: string }, fetcher?: typeof fetch) {
  if (!/^sub_[A-Za-z0-9]+$/.test(input.subscriptionId) || !/^[0-9a-f-]{36}$/i.test(input.requestId)) throw new Error("A verified Stripe subscription is required");
  const entity = stripeMerchantForCategory("gym_membership");
  const config = readStripeMerchantConfig(entity); assertStripeLiveCheckoutEnabled(entity, config.mode);
  return (async () => {
    await verifyStripeMerchantAccount(entity, fetcher);
    const body = new URLSearchParams({ cancel_at: "" });
    return stripeMerchantRequest<{ id: string; status: string; cancel_at: number | null; customer: string | { id: string } }>(entity, `/subscriptions/${encodeURIComponent(input.subscriptionId)}`, {
      method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", "Idempotency-Key": `r12-member-cancellation-reversal-${input.requestId}` }, body,
    }, fetcher);
  })();
}

export function createExistingMembershipObligationCheckout(input: Parameters<typeof buildExistingMembershipObligationCheckoutBody>[0], fetcher?: typeof fetch) {
  assertExistingMemberStripeActionEnabled();
  const entity = stripeMerchantForCategory("gym_membership");
  const config = readStripeMerchantConfig(entity); assertStripeLiveCheckoutEnabled(entity, config.mode);
  const body = buildExistingMembershipObligationCheckoutBody(input);
  return (async () => {
    await verifyStripeMerchantAccount(entity, fetcher);
    return stripeMerchantRequest<StripeExistingMemberCheckoutSession>(entity, "/checkout/sessions", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", "Idempotency-Key": `r12-existing-member-obligation-${input.checkoutId}` }, body }, fetcher);
  })();
}

export function buildExistingMemberSubscriptionBody(input: { setupId: string; memberId: string; membershipId: string; stripeCustomerId: string; paymentMethodId: string; amountMinor: number; currency: string; frequency: "weekly" | "monthly" | "quarterly" | "annual"; nextDueAt: string }) {
  if (!/^cus_[A-Za-z0-9]+$/.test(input.stripeCustomerId) || !/^pm_[A-Za-z0-9]+$/.test(input.paymentMethodId)
    || !Number.isSafeInteger(input.amountMinor) || input.amountMinor <= 0 || !/^[A-Z]{3}$/.test(input.currency)
    || !Number.isFinite(Date.parse(input.nextDueAt)) || Date.parse(input.nextDueAt) < Date.now() + 48 * 60 * 60 * 1000) throw new Error("Verified future membership billing terms are required");
  const interval = input.frequency === "quarterly" ? "month" : input.frequency === "annual" ? "year" : input.frequency === "weekly" ? "week" : "month";
  const intervalCount = input.frequency === "quarterly" ? "3" : "1";
  if (!["weekly", "monthly", "quarterly", "annual"].includes(input.frequency)) throw new Error("Unsupported recurring cadence");
  const trialEnd = Math.floor(Date.parse(input.nextDueAt) / 1000);
  return new URLSearchParams({
    customer: input.stripeCustomerId, "default_payment_method": input.paymentMethodId,
    collection_method: "charge_automatically", "payment_behavior": "error_if_incomplete",
    "items[0][price_data][currency]": input.currency.toLowerCase(), "items[0][price_data][unit_amount]": String(input.amountMinor),
    "items[0][price_data][recurring][interval]": interval, "items[0][price_data][recurring][interval_count]": intervalCount,
    "items[0][price_data][product_data][name]": "Madhouse existing membership",
    "trial_end": String(trialEnd), "proration_behavior": "none",
    "metadata[existing_membership_setup_id]": input.setupId, "metadata[member_id]": input.memberId,
    "metadata[membership_id]": input.membershipId, "metadata[merchant_entity]": "madhouse_franchise",
  });
}

export function createExistingMemberStripeSubscription(input: Parameters<typeof buildExistingMemberSubscriptionBody>[0], fetcher?: typeof fetch) {
  assertExistingMemberStripeActionEnabled();
  const entity = stripeMerchantForCategory("gym_membership");
  const config = readStripeMerchantConfig(entity); assertStripeLiveCheckoutEnabled(entity, config.mode);
  const body = buildExistingMemberSubscriptionBody(input);
  return (async () => {
    await verifyStripeMerchantAccount(entity, fetcher);
    return stripeMerchantRequest<{ id: string; customer: string; status: string; current_period_end?: number }>(entity, "/subscriptions", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", "Idempotency-Key": `r12-existing-member-subscription-${input.setupId}` }, body }, fetcher);
  })();
}

export type StripeCharge = { id: string; invoice: string | null; payment_intent: string | null; customer: string | null };
export type StripeInvoice = {
  id: string; customer: string | null; subscription: string | null; metadata?: Record<string, string>;
  subscription_details?: { metadata?: Record<string, string> };
  parent?: { subscription_details?: { subscription?: string | null; metadata?: Record<string, string> } };
};

export function retrieveStripeCheckoutSession(id: string, fetcher?: typeof fetch) {
  return (async () => { await verifyStripeMerchantAccount("madhouse_franchise", fetcher); return stripeMerchantRequest<StripeCheckoutSession>("madhouse_franchise", `/checkout/sessions/${encodeURIComponent(id)}`, {}, fetcher); })();
}

export function expireStripeCheckoutSession(id: string, fetcher?: typeof fetch) {
  if (!/^cs_[A-Za-z0-9]+$/.test(id)) throw new Error("A verified Stripe Checkout session is required");
  return (async () => {
    await verifyStripeMerchantAccount("madhouse_franchise", fetcher);
    return stripeMerchantRequest<StripeCheckoutSession>("madhouse_franchise", `/checkout/sessions/${encodeURIComponent(id)}/expire`, {
      method: "POST", headers: { "Idempotency-Key": `r12-expire-unsafe-join-${id}` },
    }, fetcher);
  })();
}

export function retrieveStripeCharge(id: string, fetcher?: typeof fetch) {
  return (async () => { await verifyStripeMerchantAccount("madhouse_franchise", fetcher); return stripeMerchantRequest<StripeCharge>("madhouse_franchise", `/charges/${encodeURIComponent(id)}`, {}, fetcher); })();
}

export function retrieveStripeInvoice(id: string, fetcher?: typeof fetch) {
  return (async () => { await verifyStripeMerchantAccount("madhouse_franchise", fetcher); return stripeMerchantRequest<StripeInvoice>("madhouse_franchise", `/invoices/${encodeURIComponent(id)}`, {}, fetcher); })();
}

export function createStripeCheckoutSession(input: {
  requestId: string; generation: number; membershipProductId: string; email: string; productName: string; checkoutKind: string;
  joiningFeeMinor: number; recurringAmountMinor: number; firstPeriodMinor?: number; recurringStartsAt?: string; upfrontAmountMinor: number; currency: string;
  expiresAt?: number;
  stripeCustomerId?: string | null;
  successUrl: string; cancelUrl: string;
}, fetcher?: typeof fetch) {
  const monthly = input.checkoutKind === "monthly_recurring";
  const firstPeriodMinor = input.firstPeriodMinor ?? input.recurringAmountMinor;
  const introductoryPeriod = monthly && firstPeriodMinor < input.recurringAmountMinor;
  if (!Number.isSafeInteger(input.upfrontAmountMinor) || !Number.isSafeInteger(input.recurringAmountMinor) || !Number.isSafeInteger(input.joiningFeeMinor)
    || input.upfrontAmountMinor <= 0 || input.recurringAmountMinor <= 0 || input.joiningFeeMinor < 0
    || !Number.isSafeInteger(firstPeriodMinor) || firstPeriodMinor <= 0 || firstPeriodMinor > input.recurringAmountMinor
    || input.upfrontAmountMinor !== firstPeriodMinor + input.joiningFeeMinor
    || (introductoryPeriod && (!input.recurringStartsAt || !Number.isFinite(Date.parse(input.recurringStartsAt)) || Date.parse(input.recurringStartsAt) < Date.now() + 48 * 60 * 60 * 1000))) throw new Error("Stripe checkout totals are invalid");
  const body = new URLSearchParams({
    mode: monthly ? "subscription" : "payment",
    success_url: input.successUrl,
    cancel_url: input.cancelUrl,
    client_reference_id: input.requestId,
    "payment_method_types[0]": "card",
    "line_items[0][quantity]": "1",
    "line_items[0][price_data][currency]": input.currency.toLowerCase(),
    "line_items[0][price_data][unit_amount]": String(input.recurringAmountMinor),
    "line_items[0][price_data][product_data][name]": input.productName,
    "line_items[0][price_data][product_data][metadata][merchant_entity]": "madhouse_franchise",
    "line_items[0][price_data][product_data][metadata][membership_product_id]": input.membershipProductId,
    "metadata[join_request_id]": input.requestId,
    "metadata[join_generation]": String(input.generation),
    "metadata[merchant_entity]": "madhouse_franchise",
    "metadata[membership_product_id]": input.membershipProductId,
  });
  if (input.stripeCustomerId) {
    if (!/^cus_[A-Za-z0-9]+$/.test(input.stripeCustomerId)) throw new Error("Stripe customer reference is invalid");
    body.set("customer", input.stripeCustomerId);
  } else {
    body.set("customer_email", input.email);
  }
  if (input.expiresAt !== undefined) {
    const remaining = input.expiresAt - Math.floor(Date.now() / 1000);
    if (!Number.isSafeInteger(input.expiresAt) || remaining < 30 * 60 || remaining > 24 * 60 * 60) {
      throw new Error("Stripe checkout expiry is outside the supported 30-minute to 24-hour window");
    }
    body.set("expires_at", String(input.expiresAt));
  }
  if (monthly) {
    body.set("line_items[0][price_data][recurring][interval]", "month");
    body.set("subscription_data[metadata][join_request_id]", input.requestId);
    body.set("subscription_data[metadata][join_generation]", String(input.generation));
    body.set("subscription_data[metadata][merchant_entity]", "madhouse_franchise");
    body.set("subscription_data[metadata][membership_product_id]", input.membershipProductId);
    if (introductoryPeriod) {
      body.set("subscription_data[trial_end]", String(Math.floor(Date.parse(input.recurringStartsAt!) / 1000)));
      body.set("line_items[1][quantity]", "1");
      body.set("line_items[1][price_data][currency]", input.currency.toLowerCase());
      body.set("line_items[1][price_data][unit_amount]", String(firstPeriodMinor));
      body.set("line_items[1][price_data][product_data][name]", "First month membership offer");
      body.set("line_items[1][price_data][product_data][metadata][merchant_entity]", "madhouse_franchise");
      body.set("line_items[1][price_data][product_data][metadata][membership_product_id]", input.membershipProductId);
    }
  } else {
    if (!input.stripeCustomerId) body.set("customer_creation", "always");
    body.set("payment_intent_data[metadata][join_request_id]", input.requestId);
    body.set("payment_intent_data[metadata][join_generation]", String(input.generation));
    body.set("payment_intent_data[metadata][merchant_entity]", "madhouse_franchise");
    body.set("payment_intent_data[metadata][membership_product_id]", input.membershipProductId);
  }
  if (input.joiningFeeMinor > 0) {
    const line = introductoryPeriod ? 2 : 1;
    body.set(`line_items[${line}][quantity]`, "1");
    body.set(`line_items[${line}][price_data][currency]`, input.currency.toLowerCase());
    body.set(`line_items[${line}][price_data][unit_amount]`, String(input.joiningFeeMinor));
    body.set(`line_items[${line}][price_data][product_data][name]`, "Madhouse joining fee");
    body.set(`line_items[${line}][price_data][product_data][metadata][merchant_entity]`, "madhouse_franchise");
    body.set(`line_items[${line}][price_data][product_data][metadata][membership_product_id]`, input.membershipProductId);
  }
  return (async () => {
    const entity = stripeMerchantForCategory("gym_membership");
    const config = readStripeMerchantConfig(entity);
    assertStripeLiveCheckoutEnabled(entity, config.mode);
    await verifyStripeMerchantAccount(entity, fetcher);
    return stripeMerchantRequest<StripeCheckoutSession>(entity, "/checkout/sessions", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", "Idempotency-Key": `r12-join-${input.requestId}-stripe-${input.generation}` },
      body,
    }, fetcher);
  })();
}

function classStripeConfig() {
  const entity = stripeMerchantForCategory("class_booking");
  return readStripeMerchantConfig(entity);
}

async function classStripeRequest<T>(path: string, init: RequestInit = {}, fetcher: typeof fetch = fetch): Promise<T> {
  classStripeConfig();
  await verifyStripeMerchantAccount("madhouse_products_services", fetcher);
  return stripeMerchantRequest<T>("madhouse_products_services", path, init, fetcher);
}

export function createStripeClassCheckoutSession(input: {
  bookingId: string; sessionId: string; amountMinor: number; currency: string; successUrl: string; cancelUrl: string;
}, fetcher?: typeof fetch) {
  if (input.amountMinor !== 1000 || input.currency !== "GBP") throw new Error("Class checkout must be £10 GBP");
  const body = new URLSearchParams({
    mode: "payment", success_url: input.successUrl, cancel_url: input.cancelUrl,
    client_reference_id: input.bookingId, "payment_method_types[0]": "card",
    "line_items[0][quantity]": "1", "line_items[0][price_data][currency]": "gbp",
    "line_items[0][price_data][unit_amount]": "1000", "line_items[0][price_data][product_data][name]": "Madhouse class · £10",
    "metadata[booking_id]": input.bookingId, "metadata[session_id]": input.sessionId,
    "payment_intent_data[metadata][booking_id]": input.bookingId,
    "payment_intent_data[metadata][session_id]": input.sessionId,
  });
  return (async () => {
    const config = classStripeConfig();
    const entity = stripeMerchantForCategory("class_booking");
    assertStripeLiveCheckoutEnabled(entity, config.mode);
    await verifyStripeMerchantAccount(entity, fetcher);
    return stripeMerchantRequest<StripeCheckoutSession>(entity, "/checkout/sessions", {
      method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", "Idempotency-Key": `r12-madhouse-class-${input.bookingId}` }, body,
    }, fetcher);
  })();
}

export function retrieveStripeClassCheckoutSession(id: string, fetcher?: typeof fetch) {
  return classStripeRequest<StripeCheckoutSession>(`/checkout/sessions/${encodeURIComponent(id)}`, {}, fetcher);
}

export function expireStripeClassCheckoutSession(id: string, fetcher?: typeof fetch) {
  return classStripeRequest<StripeCheckoutSession>(`/checkout/sessions/${encodeURIComponent(id)}/expire`, { method: "POST" }, fetcher);
}
