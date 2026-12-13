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
 * Club Manager creates its collections through a Stripe Connect application.
 * A signed event with both Connect origin fields is not an R12 join or an
 * existing-member collection unless it also matched one of those explicit
 * R12 flows first. These events are acknowledged without changing R12 state.
 */
export function isExternallyManagedStripePayment(event: StripeOriginEvent): boolean {
  if (!externallyManagedPaymentEvents.has(event.type)) return false;
  const object = event.data?.object;
  if (!object) return false;
  return typeof object.application === "string"
    && /^ca_[A-Za-z0-9]+$/.test(object.application)
    && typeof object.application_fee_amount === "number"
    && Number.isSafeInteger(object.application_fee_amount)
    && object.application_fee_amount > 0;
}
