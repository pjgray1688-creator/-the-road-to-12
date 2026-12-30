import assert from "node:assert/strict";
import test from "node:test";
import { appBaseUrlStatus } from "../lib/site-url";
import { launchReadiness } from "../lib/launch-readiness";
import { madhouseCustomerEmailAvailable } from "../lib/notification-provider";
import { inspectSmtpConfiguration } from "../lib/smtp-config";
import { verifyInternalWorkerAuth } from "../lib/internal-worker-auth";

const env = (values: Record<string, string> = {}) => ({ NODE_ENV: "test", ...values }) as NodeJS.ProcessEnv;

test("app URL prefers R12_APP_BASE_URL and pins production callbacks to the canonical app origin", () => {
  assert.deepEqual(appBaseUrlStatus({ NODE_ENV: "production", VERCEL_ENV: "production", R12_APP_BASE_URL: "https://app.r12.live", NEXT_PUBLIC_SITE_URL: "https://legacy.example.test" } as NodeJS.ProcessEnv), {
    status: "configured", source: "R12_APP_BASE_URL", effectiveUrl: "https://app.r12.live",
  });
  const canonical = appBaseUrlStatus({ R12_APP_BASE_URL: "https://app.r12.live", NODE_ENV: "production", VERCEL_ENV: "production" } as NodeJS.ProcessEnv);
  assert.deepEqual(canonical, { status: "configured", source: "R12_APP_BASE_URL", effectiveUrl: "https://app.r12.live" });
  const invalid = appBaseUrlStatus({ R12_APP_BASE_URL: "https://the-road-to-12.vercel.app", NODE_ENV: "production", VERCEL_ENV: "production" } as NodeJS.ProcessEnv);
  assert.equal(invalid.status, "invalid");
  assert.equal(invalid.effectiveUrl, "https://app.r12.live");
});

test("launch readiness reports missing and invalid settings without returning their values", () => {
  const checks = launchReadiness({
    NODE_ENV: "production", R12_APP_BASE_URL: "https://the-road-to-12.vercel.app", STRIPE_FRANCHISE_SECRET_KEY: "sk_test_private",
    STRIPE_FRANCHISE_WEBHOOK_SECRET: "whsec_private", GOCARDLESS_CARLTON_ENVIRONMENT: "production", GOCARDLESS_CARLTON_ACCESS_TOKEN: "token_private",
  } as NodeJS.ProcessEnv);
  assert.equal(checks.find(check => check.key === "stripeFRANCHISESecret")?.state, "invalid");
  assert.equal(checks.find(check => check.key === "stripeFRANCHISEMode")?.state, "missing");
  assert.equal(checks.find(check => check.key === "stripeFRANCHISEAccount")?.state, "missing");
  assert.equal(checks.find(check => check.key === "goCardlessCARLTONEnvironment")?.state, "invalid");
  assert.equal(checks.find(check => check.key === "billingWorker")?.state, "missing");
  assert.equal(checks.find(check => check.key === "emailProvider")?.state, "missing");
  assert.equal(checks.find(check => check.key === "memberActivationGate")?.state, "disabled");
  assert.equal(checks.find(check => check.key === "workerSchedules")?.state, "external_verification_required");
  assert.match(checks.find(check => check.key === "workerSchedules")?.detail ?? "", /daily at 06:00 UTC/);
  assert.equal(checks.find(check => check.key === "supabaseAnon")?.state, "missing");
  assert.doesNotMatch(JSON.stringify(checks), /private|whsec|token_private/);
});

test("Stripe readiness keeps each legal merchant mode, key, account and webhook separate", () => {
  const testChecks = launchReadiness({ NODE_ENV: "test", STRIPE_FRANCHISE_MODE: "test", STRIPE_FRANCHISE_SECRET_KEY: "sk_test_private", STRIPE_FRANCHISE_ACCOUNT_ID: "acct_franchise", STRIPE_FRANCHISE_WEBHOOK_SECRET: "whsec_franchise", STRIPE_PRODUCTS_SERVICES_MODE: "test", STRIPE_PRODUCTS_SERVICES_SECRET_KEY: "sk_test_services", STRIPE_PRODUCTS_SERVICES_ACCOUNT_ID: "acct_services", STRIPE_PRODUCTS_SERVICES_WEBHOOK_SECRET: "whsec_services", STRIPE_PRODUCTS_SERVICES_CLASS_WEBHOOK_SECRET: "whsec_classes" } as NodeJS.ProcessEnv);
  for (const prefix of ["FRANCHISE", "PRODUCTS_SERVICES"]) for (const suffix of ["Secret", "Mode", "Account", "Webhook"]) assert.equal(testChecks.find(check => check.key === `stripe${prefix}${suffix}`)?.state, "configured");
  assert.equal(testChecks.find(check => check.key === "madhouseClassStripeWebhook")?.state, "configured");
  assert.equal(testChecks.find(check => check.key === "stripeFRANCHISELiveCheckout")?.state, "disabled");
  assert.equal(testChecks.find(check => check.key === "stripePRODUCTS_SERVICESLiveCheckout")?.state, "disabled");
  const restrictedLive = launchReadiness({ NODE_ENV: "production", STRIPE_FRANCHISE_MODE: "live", STRIPE_FRANCHISE_SECRET_KEY: "rk_live_FranchiseFixture", STRIPE_FRANCHISE_ACCOUNT_ID: "acct_franchise", STRIPE_FRANCHISE_WEBHOOK_SECRET: "whsec_franchise", STRIPE_PRODUCTS_SERVICES_MODE: "live", STRIPE_PRODUCTS_SERVICES_SECRET_KEY: "rk_live_ProductsFixture", STRIPE_PRODUCTS_SERVICES_ACCOUNT_ID: "acct_products", STRIPE_PRODUCTS_SERVICES_WEBHOOK_SECRET: "whsec_products" } as NodeJS.ProcessEnv);
  assert.equal(restrictedLive.find(check => check.key === "stripeFRANCHISESecret")?.state, "configured");
  assert.equal(restrictedLive.find(check => check.key === "stripePRODUCTS_SERVICESSecret")?.state, "configured");
  assert.equal(restrictedLive.find(check => check.key === "stripeMerchantIsolation")?.state, "configured");
  const explicitlyEnabled = launchReadiness({ NODE_ENV: "production", STRIPE_FRANCHISE_MODE: "live", STRIPE_FRANCHISE_SECRET_KEY: "sk_live_franchise", STRIPE_FRANCHISE_ACCOUNT_ID: "acct_franchise", STRIPE_FRANCHISE_WEBHOOK_SECRET: "whsec_franchise", STRIPE_FRANCHISE_LIVE_ENABLED: "true" } as NodeJS.ProcessEnv);
  assert.equal(explicitlyEnabled.find(check => check.key === "stripeFRANCHISELiveCheckout")?.state, "configured");
  const wrongMode = launchReadiness({ NODE_ENV: "production", STRIPE_FRANCHISE_MODE: "test", STRIPE_FRANCHISE_SECRET_KEY: "sk_test_private", STRIPE_FRANCHISE_ACCOUNT_ID: "acct_franchise", STRIPE_FRANCHISE_WEBHOOK_SECRET: "whsec_franchise" } as NodeJS.ProcessEnv);
  assert.equal(wrongMode.find(check => check.key === "stripeFRANCHISESecret")?.state, "invalid");
  assert.equal(wrongMode.find(check => check.key === "stripeFRANCHISEMode")?.state, "invalid");
  assert.doesNotMatch(JSON.stringify(testChecks), /sk_test_private|acct_franchise|whsec_services|whsec_classes/);
});

test("production readiness requires each GoCardless account to use live mode and validates Supabase public configuration", () => {
  const checks = launchReadiness({ NODE_ENV: "production", GOCARDLESS_CARLTON_ENVIRONMENT: "sandbox", GOCARDLESS_ROTHERHAM_ENVIRONMENT: "live", NEXT_PUBLIC_SUPABASE_URL: "http://localhost:54321", NEXT_PUBLIC_SUPABASE_ANON_KEY: "public" } as NodeJS.ProcessEnv);
  assert.equal(checks.find(check => check.key === "goCardlessCARLTONEnvironment")?.state, "invalid");
  assert.equal(checks.find(check => check.key === "goCardlessROTHERHAMEnvironment")?.state, "configured");
  assert.equal(checks.find(check => check.key === "goCardlessCollectionsWorker")?.state, "disabled");
  assert.equal(checks.find(check => check.key === "supabaseUrl")?.state, "invalid");
  assert.equal(checks.find(check => check.key === "supabaseAnon")?.state, "configured");
});

test("worker auth accepts Vercel CRON_SECRET alongside dedicated worker credentials", () => {
  const request = new Request("https://app.test/worker", { headers: { authorization: "Bearer cron-secret" } });
  assert.equal(verifyInternalWorkerAuth(request, ["dedicated-secret", "cron-secret"]), "authorized");
  assert.equal(verifyInternalWorkerAuth(request, ["dedicated-secret"]), "unauthorized");
  assert.equal(verifyInternalWorkerAuth(new Request("https://app.test/worker"), [undefined]), "missing_configuration");
});

test("SMTP configuration accepts an authenticated required-STARTTLS relay without exposing secrets", () => {
  const config = env({
    R12_EMAIL_PROVIDER: "smtp",
    SMTP_HOST: "smtp.example.test", SMTP_PORT: "587", SMTP_SECURE: "false",
    SMTP_USERNAME: "private-user", SMTP_PASSWORD: "private-password",
  });
  const result = inspectSmtpConfiguration(config);
  assert.equal(result.state, "configured");
  assert.equal(result.configuration?.port, 587);
  assert.equal(result.configuration?.secure, false);
  assert.equal(result.configuration?.requireTLS, true);
  assert.equal(result.configuration?.from.members.address, "members@r12.live");
  const readiness = launchReadiness(config);
  assert.doesNotMatch(JSON.stringify(readiness), /private-user|private-password/);
  assert.equal(readiness.find(check => check.key === "smtpAuth")?.state, "configured");
  assert.equal(readiness.find(check => check.key === "emailProvider")?.state, "configured");
  assert.equal(readiness.find(check => check.key === "memberActivationGate")?.state, "disabled");
});

test("Madhouse member invitation readiness checks the branded sender and the SMTP profile that actually delivers it", () => {
  const configured = env({
    R12_EMAIL_PROVIDER: "smtp",
    MADHOUSE_APPAREL_SMTP_HOST: "mail.spacemail.com", MADHOUSE_APPAREL_SMTP_PORT: "465", MADHOUSE_APPAREL_SMTP_SECURE: "true",
    MADHOUSE_APPAREL_SMTP_USERNAME: "secret-user", MADHOUSE_APPAREL_SMTP_PASSWORD: "secret-password",
    MADHOUSE_APPAREL_EMAIL_FROM: "contact@madhousegym.online", MADHOUSE_APPAREL_EMAIL_FROM_NAME: "Madhouse Gym",
    MADHOUSE_APPAREL_EMAIL_SENDER_VERIFIED: "true",
  });
  assert.equal(madhouseCustomerEmailAvailable(configured), true);
  assert.equal(launchReadiness(configured).find(check => check.key === "madhouseMemberInvitationEmail")?.state, "configured");

  const genericOnly = env({
    R12_EMAIL_PROVIDER: "smtp", SMTP_HOST: "mail.spacemail.com", SMTP_PORT: "465", SMTP_SECURE: "true",
    SMTP_USERNAME: "r12-user", SMTP_PASSWORD: "r12-password",
    MADHOUSE_APPAREL_EMAIL_FROM: "contact@madhousegym.online", MADHOUSE_APPAREL_EMAIL_FROM_NAME: "Madhouse Gym",
    MADHOUSE_APPAREL_EMAIL_SENDER_VERIFIED: "true",
  });
  assert.equal(madhouseCustomerEmailAvailable(genericOnly), false);
  assert.equal(launchReadiness(genericOnly).find(check => check.key === "madhouseMemberInvitationEmail")?.state, "missing");

  assert.equal(madhouseCustomerEmailAvailable({ ...configured, MADHOUSE_APPAREL_EMAIL_FROM_NAME: "Madhouse Apparel" } as NodeJS.ProcessEnv), false);
  assert.equal(madhouseCustomerEmailAvailable({ ...configured, MADHOUSE_APPAREL_EMAIL_SENDER_VERIFIED: "false" } as NodeJS.ProcessEnv), false);
  assert.doesNotMatch(JSON.stringify(launchReadiness(configured)), /secret-user|secret-password/);
});

test("Madhouse health document keys and encrypted email gate are validated without disclosing secrets", () => {
  const key = Buffer.alloc(32, 3).toString("base64");
  const missing = launchReadiness(env());
  assert.equal(missing.find(check => check.key === "madhouseHealthAnswerEncryption")?.state, "missing");
  assert.equal(missing.find(check => check.key === "madhouseHealthDocumentEmail")?.state, "disabled");
  const configured = launchReadiness(env({ R12_MADHOUSE_HEALTH_ENCRYPTION_KEY: key, R12_MADHOUSE_HEALTH_DOCUMENT_PASSWORD_KEY: key, R12_MADHOUSE_HEALTH_DOCUMENT_EMAIL_ENABLED: "true" }));
  assert.equal(configured.find(check => check.key === "madhouseHealthAnswerEncryption")?.state, "configured");
  assert.equal(configured.find(check => check.key === "madhouseHealthDocumentPassword")?.state, "configured");
  assert.equal(configured.find(check => check.key === "madhouseHealthDocumentEmail")?.state, "configured");
  assert.equal(launchReadiness(env({ R12_MADHOUSE_HEALTH_ENCRYPTION_KEY: "not-a-key" })).find(check => check.key === "madhouseHealthAnswerEncryption")?.state, "invalid");
  assert.doesNotMatch(JSON.stringify(configured), /AwMDAwMDAwMDAw/);
});

test("SMTP readiness distinguishes missing required config and malformed host, port, and TLS mode", () => {
  assert.equal(inspectSmtpConfiguration(env()).checks.find(check => check.key === "smtpHost")?.state, "missing");
  for (const port of ["abc", "0", "65536"]) {
    const result = inspectSmtpConfiguration(env({ SMTP_HOST: "smtp.example.test", SMTP_PORT: port, SMTP_SECURE: "true" }));
    assert.equal(result.checks.find(check => check.key === "smtpPort")?.state, "invalid");
  }
  assert.equal(inspectSmtpConfiguration(env({ SMTP_HOST: "https://smtp.example.test", SMTP_PORT: "465", SMTP_SECURE: "true" })).checks.find(check => check.key === "smtpHost")?.state, "invalid");
  assert.equal(inspectSmtpConfiguration(env({ SMTP_HOST: "smtp.example.test", SMTP_PORT: "465", SMTP_SECURE: "TRUE" })).checks.find(check => check.key === "smtpSecure")?.state, "invalid");
  assert.equal(inspectSmtpConfiguration(env({ SMTP_HOST: "smtp.example.test", SMTP_PORT: "587", SMTP_SECURE: "false" })).checks.find(check => check.key === "smtpSecure")?.state, "configured");
  assert.equal(inspectSmtpConfiguration(env({ SMTP_HOST: "smtp.example.test", SMTP_PORT: "587", SMTP_SECURE: "true" })).checks.find(check => check.key === "smtpSecure")?.state, "invalid");
});

test("SMTP authentication credentials must be paired and sender addresses validated", () => {
  const partial = inspectSmtpConfiguration(env({ SMTP_HOST: "smtp.example.test", SMTP_PORT: "465", SMTP_SECURE: "true", SMTP_USERNAME: "user" }));
  assert.equal(partial.state, "invalid");
  assert.equal(partial.checks.find(check => check.key === "smtpAuth")?.state, "invalid");
  const sender = inspectSmtpConfiguration(env({ SMTP_HOST: "smtp.example.test", SMTP_PORT: "465", SMTP_SECURE: "true", R12_EMAIL_FROM_MEMBERS: "not-an-address" }));
  assert.equal(sender.checks.find(check => check.key === "smtpSenderMembers")?.state, "invalid");
  assert.equal(sender.checks.find(check => check.key === "smtpSenderStaff")?.state, "configured");
  assert.equal(sender.checks.find(check => check.key === "smtpSenderBilling")?.state, "configured");
});

test("production launch checklist documents canonical webhook, callback, and worker URLs", async () => {
  const { readFile } = await import("node:fs/promises");
  const checklist = await readFile("docs/r12-launch-configuration.md", "utf8");
  for (const route of ["/api/webhooks/stripe", "/api/webhooks/stripe/products-services", "/api/webhooks/gocardless", "/api/club/join/gocardless/complete", "/api/internal/membership-billing-worker", "/api/internal/supplier-import-worker", "/api/internal/notification-worker", "/api/internal/health-retention-worker", "/api/internal/active-sports-cycle-worker", "/api/internal/active-sports-stock-worker", "0 6 * * *", "*/5 * * * *", "30 6 * * *", "0 11,12 * * 2", "0 7,8 * * 6"]) assert.ok(checklist.includes(route));
  assert.match(checklist, /Generic supplier-import jobs have no automatic schedule/);
  assert.match(checklist, /does not fetch supplier stock/);
  assert.match(checklist, /imports synchronously/);
  assert.match(checklist, /Membership billing and health retention run daily[\s\S]*notification worker polls every five minutes/i);
  assert.match(checklist, /Vercel plan supports multiple daily cron invocations/i);
  assert.match(checklist, /Site URL/);
  assert.match(checklist, /https:\/\/app\.r12\.live/);
  assert.match(checklist, /Dashboard endpoint registrations and signing-secret associations must be checked/);
  const vercel = JSON.parse(await readFile("vercel.json", "utf8"));
  assert.deepEqual(vercel.crons, [
    { path: "/api/internal/membership-billing-worker", schedule: "0 6 * * *" },
    { path: "/api/internal/notification-worker", schedule: "*/5 * * * *" },
    { path: "/api/internal/madhouse-grace-evaluation", schedule: "45 6 * * *" },
    { path: "/api/internal/health-retention-worker", schedule: "30 6 * * *" },
    { path: "/api/internal/madhouse-member-population-snapshot", schedule: "58 22,23 * * *" },
    { path: "/api/internal/active-sports-cycle-worker", schedule: "0 11,12 * * 2" },
    { path: "/api/internal/active-sports-stock-worker", schedule: "0 7,8 * * 6" },
    { path: "/api/internal/stripe-legacy-payment-reconciliation", schedule: "*/15 * * * *" },
    { path: "/api/internal/gocardless-legacy-payment-reconciliation", schedule: "7,22,37,52 * * * *" },
  ]);
  assert.equal(vercel.crons.find((cron: { path: string }) => cron.path === "/api/internal/membership-billing-worker")?.schedule, "0 6 * * *");
  assert.equal(vercel.crons.find((cron: { path: string }) => cron.path === "/api/internal/notification-worker")?.schedule, "*/5 * * * *");
});
