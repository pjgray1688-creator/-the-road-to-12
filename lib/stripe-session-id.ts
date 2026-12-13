/** Accept only Stripe's documented test- and live-mode Checkout Session IDs. */
export function isStripeCheckoutSessionId(value: unknown): value is string {
  return typeof value === "string" && /^cs_(?:test|live)_[A-Za-z0-9]+$/.test(value);
}
