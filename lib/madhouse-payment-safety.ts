import type { StripeMerchantEntity } from "./stripe-merchant";
import { assertStripeLiveCheckoutEnabled } from "./stripe-routing-policy";
import { MADHOUSE_PRODUCTION_ORGANISATION_ID, MADHOUSE_PUBLIC_JOINING_TEST_ORGANISATION_ID } from "./madhouse-public-joining";

type PaymentEnvironment = Partial<Pick<NodeJS.ProcessEnv, "NODE_ENV" | "VERCEL_ENV" | "STRIPE_FRANCHISE_LIVE_ENABLED" | "STRIPE_PRODUCTS_SERVICES_LIVE_ENABLED">>;

/** Bind Madhouse checkout mode to its tenant and deployment environment. Test
 * members on the isolated Preview can never be routed to a live Stripe account. */
export function assertMadhouseStripeEnvironment(
  organisationId: string,
  merchant: StripeMerchantEntity,
  mode: "test" | "live",
  env: PaymentEnvironment = process.env,
) {
  if (organisationId === MADHOUSE_PUBLIC_JOINING_TEST_ORGANISATION_ID) {
    if (env.VERCEL_ENV === "production" || (env.NODE_ENV === "production" && env.VERCEL_ENV !== "preview") || mode !== "test") {
      throw new Error("Madhouse Launch Testing checkout must use the isolated Stripe test account");
    }
    return;
  }
  if (organisationId === MADHOUSE_PRODUCTION_ORGANISATION_ID) {
    if (env.VERCEL_ENV !== "production" || mode !== "live") {
      throw new Error("Madhouse Production checkout must use its live merchant in Production");
    }
    assertStripeLiveCheckoutEnabled(merchant, mode, env);
    return;
  }
  throw new Error("Madhouse checkout tenant could not be verified");
}
