type StripeOriginEvent = {
  type: string;
  data?: { object?: Record<string, unknown> };
};

const externallyManagedPaymentEvents = new Set([
  "payment_intent.payment_failed",
  "payment_intent.succeeded",
  "payment_intent.processing",
]);

/**
 * Club Manager's Stripe Connect collections are signed by the Franchise
 * endpoint and include both the Connect application and its fee. Treat only
 * those verified events as externally owned; ordinary R12 events continue
 * through the normal membership reconciler.
 */
export function isExternallyManagedStripePayment(event: StripeOriginEvent): boolean {
  if (!externallyManagedPaymentEvents.has(event.type)) return false;
  const object = event.data?.object;
  if (!object) return false;
  return typeof object.id === "string"
    && /^pi_[A-Za-z0-9]+$/.test(object.id)
    && typeof object.application === "string"
    && /^ca_[A-Za-z0-9]+$/.test(object.application)
    && typeof object.application_fee_amount === "number"
    && Number.isSafeInteger(object.application_fee_amount)
    && object.application_fee_amount > 0;
}

/**
 * After signature, livemode and merchant-account verification, classify a
 * Connect PaymentIntent as externally managed only when it has no valid R12
 * Commerce attempt reference. A genuine R12 attempt must always continue to
 * the normal commerce reconciliation checks.
 */
export function shouldClassifyExternalCommercePayment(event: StripeOriginEvent): boolean {
  if (!isExternallyManagedStripePayment(event)) return false;
  const metadata = event.data?.object?.metadata;
  if (metadata === undefined || metadata === null) return true;
  if (typeof metadata !== "object" || Array.isArray(metadata)) return false;
  const references = metadata as Record<string, unknown>;
  // Any supplied value, even malformed, must follow ordinary Commerce
  // validation. Only a truly absent reference is enough to classify external.
  return !Object.prototype.hasOwnProperty.call(references, "payment_attempt_id");
}
