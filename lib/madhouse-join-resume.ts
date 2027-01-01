export type MadhouseJoinResumeState = {
  status?: string | null;
  upfront_payment_state?: string | null;
  stripe_checkout_ready?: boolean | null;
} | null | undefined;

export type MadhouseJoinStep = "account" | "verify" | "details" | "payment" | "success" | "products";

/**
 * Saved applications that have not started Stripe must return through the
 * details and acceptance form. Once Stripe has been started (or payment has
 * already been confirmed), preserve the payment recovery path instead.
 */
export function madhouseJoinResumeStep(state: MadhouseJoinResumeState): MadhouseJoinStep {
  if (!state) return "products";
  if (state.status === "active") return "success";
  if (state.status === "payment_required" && state.stripe_checkout_ready !== true
    && state.upfront_payment_state !== "confirmed") return "details";
  return "payment";
}
