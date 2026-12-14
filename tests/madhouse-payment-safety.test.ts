import assert from "node:assert/strict";
import test from "node:test";
import { assertMadhouseStripeEnvironment } from "../lib/madhouse-payment-safety";
import { MADHOUSE_PRODUCTION_ORGANISATION_ID, MADHOUSE_PUBLIC_JOINING_TEST_ORGANISATION_ID } from "../lib/madhouse-public-joining";

test("Launch Testing Madhouse payments are restricted to test mode and its tenant", () => {
  assert.doesNotThrow(() => assertMadhouseStripeEnvironment(
    MADHOUSE_PUBLIC_JOINING_TEST_ORGANISATION_ID, "madhouse_franchise", "test", { VERCEL_ENV: "preview", NODE_ENV: "production" },
  ));
  assert.doesNotThrow(() => assertMadhouseStripeEnvironment(
    MADHOUSE_PUBLIC_JOINING_TEST_ORGANISATION_ID, "madhouse_products_services", "test", { VERCEL_ENV: "preview", NODE_ENV: "production" },
  ));
  assert.throws(() => assertMadhouseStripeEnvironment(
    MADHOUSE_PUBLIC_JOINING_TEST_ORGANISATION_ID, "madhouse_franchise", "live", { VERCEL_ENV: "preview", NODE_ENV: "production" },
  ), /isolated Stripe test account/);
  assert.throws(() => assertMadhouseStripeEnvironment(
    MADHOUSE_PUBLIC_JOINING_TEST_ORGANISATION_ID, "madhouse_franchise", "test", { VERCEL_ENV: "production", NODE_ENV: "production" },
  ), /isolated Stripe test account/);
});

test("Production Madhouse payments require the Production tenant, live mode and explicit merchant gate", () => {
  assert.throws(() => assertMadhouseStripeEnvironment(
    MADHOUSE_PRODUCTION_ORGANISATION_ID, "madhouse_franchise", "live", { VERCEL_ENV: "production", NODE_ENV: "production" },
  ), /not enabled/);
  assert.doesNotThrow(() => assertMadhouseStripeEnvironment(
    MADHOUSE_PRODUCTION_ORGANISATION_ID, "madhouse_franchise", "live", { VERCEL_ENV: "production", NODE_ENV: "production", STRIPE_FRANCHISE_LIVE_ENABLED: "true" },
  ));
  assert.doesNotThrow(() => assertMadhouseStripeEnvironment(
    MADHOUSE_PRODUCTION_ORGANISATION_ID, "madhouse_products_services", "live", { VERCEL_ENV: "production", NODE_ENV: "production", STRIPE_PRODUCTS_SERVICES_LIVE_ENABLED: "true" },
  ));
  assert.throws(() => assertMadhouseStripeEnvironment(
    MADHOUSE_PRODUCTION_ORGANISATION_ID, "madhouse_products_services", "test", { VERCEL_ENV: "production", NODE_ENV: "production", STRIPE_PRODUCTS_SERVICES_LIVE_ENABLED: "true" },
  ), /live merchant in Production/);
  assert.throws(() => assertMadhouseStripeEnvironment(
    MADHOUSE_PUBLIC_JOINING_TEST_ORGANISATION_ID, "madhouse_products_services", "live", { VERCEL_ENV: "production", NODE_ENV: "production", STRIPE_PRODUCTS_SERVICES_LIVE_ENABLED: "true" },
  ), /isolated Stripe test account/);
});
