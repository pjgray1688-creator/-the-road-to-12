import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { isMadhousePublicJoiningTestRecipient, madhousePublicJoiningAcceptanceOnly, madhousePublicJoiningEnabled, madhousePublicJoiningMode, madhousePublicJoiningOrganisationId } from "../lib/madhouse-public-joining";

test("Madhouse public joining is gated and uses the configured tenant by environment", () => {
  assert.equal(madhousePublicJoiningEnabled({ NODE_ENV: "production", VERCEL_ENV: "production", MADHOUSE_PUBLIC_JOINING_ENABLED: "true" }), false);
  assert.equal(madhousePublicJoiningEnabled({ NODE_ENV: "production", VERCEL_ENV: "production", MADHOUSE_PUBLIC_JOINING_ENABLED: "true", NEXT_PUBLIC_SUPABASE_URL: "https://r12-prod-project.supabase.co" }), true);
  assert.equal(madhousePublicJoiningEnabled({ NODE_ENV: "production", VERCEL_ENV: "production", MADHOUSE_PUBLIC_JOINING_ENABLED: "true", NEXT_PUBLIC_SUPABASE_URL: "https://cpfmddinellyohjcyefu.supabase.co" }), false);
  assert.equal(madhousePublicJoiningEnabled({ NODE_ENV: "production", VERCEL_ENV: "production", MADHOUSE_PUBLIC_JOINING_ENABLED: "false", NEXT_PUBLIC_SUPABASE_URL: "https://r12-prod-project.supabase.co" }), false);
  assert.equal(madhousePublicJoiningEnabled({ NODE_ENV: "production", VERCEL_ENV: "preview", MADHOUSE_PUBLIC_JOINING_ENABLED: "true", NEXT_PUBLIC_SUPABASE_URL: "https://cpfmddinellyohjcyefu.supabase.co" }), true);
  assert.equal(madhousePublicJoiningEnabled({ NODE_ENV: "production", VERCEL_ENV: "preview", MADHOUSE_PUBLIC_JOINING_ENABLED: "true", NEXT_PUBLIC_SUPABASE_URL: "https://production-project.supabase.co" }), false);
  assert.equal(madhousePublicJoiningEnabled({ NODE_ENV: "production", VERCEL_ENV: "preview", MADHOUSE_PUBLIC_JOINING_ENABLED: "true", NEXT_PUBLIC_SUPABASE_URL: "http://cpfmddinellyohjcyefu.supabase.co" }), false);
  assert.equal(madhousePublicJoiningEnabled({ NODE_ENV: "production", VERCEL_ENV: "preview" }), false);
  assert.equal(madhousePublicJoiningEnabled({ NODE_ENV: "development", MADHOUSE_PUBLIC_JOINING_ENABLED: "true", NEXT_PUBLIC_SUPABASE_URL: "https://cpfmddinellyohjcyefu.supabase.co" }), true);
  assert.equal(madhousePublicJoiningMode({ VERCEL_ENV: "production", NODE_ENV: "production" }), "production");
  assert.equal(madhousePublicJoiningOrganisationId({ VERCEL_ENV: "production", NODE_ENV: "production" }), "fa44592a-1593-4ad3-a621-63a4a4bcbceb");
  assert.equal(madhousePublicJoiningOrganisationId({ VERCEL_ENV: "preview" }), "59a3cef9-13ce-4ce3-b231-8011d3c678d4");
});

test("isolated joining recipient allowlist is explicit and case-insensitive", () => {
  const env = { MADHOUSE_PUBLIC_JOINING_TEST_RECIPIENTS: "qa@example.test, operator@example.test " };
  assert.equal(isMadhousePublicJoiningTestRecipient("QA@example.test", env), true);
  assert.equal(isMadhousePublicJoiningTestRecipient("customer@example.test", env), false);
  assert.equal(isMadhousePublicJoiningTestRecipient("", env), false);
  assert.equal(isMadhousePublicJoiningTestRecipient("qa@example.test", {}), false);
});

test("Production acceptance mode is exact-recipient, exact-tenant, and Day Pass only", () => {
  const acceptance = { NODE_ENV: "production", VERCEL_ENV: "production", NEXT_PUBLIC_SUPABASE_URL: "https://fesbwmpmxeqvkqkhigod.supabase.co", R12_MADHOUSE_PUBLIC_JOINING_ACCEPTANCE_ENABLED: "true", R12_MADHOUSE_PUBLIC_JOINING_ACCEPTANCE_RECIPIENT: "testing3@r12.live" } as const;
  assert.equal(madhousePublicJoiningAcceptanceOnly(acceptance), true);
  assert.equal(madhousePublicJoiningEnabled(acceptance), true);
  assert.equal(madhousePublicJoiningAcceptanceOnly({ ...acceptance, R12_MADHOUSE_PUBLIC_JOINING_ACCEPTANCE_RECIPIENT: "testing2@r12.live" }), false);
  assert.equal(madhousePublicJoiningAcceptanceOnly({ ...acceptance, VERCEL_ENV: "preview", NEXT_PUBLIC_SUPABASE_URL: "https://cpfmddinellyohjcyefu.supabase.co" }), false);
  assert.equal(madhousePublicJoiningAcceptanceOnly({ ...acceptance, NEXT_PUBLIC_SUPABASE_URL: "https://other-prod.supabase.co" }), false);
  assert.equal(madhousePublicJoiningAcceptanceOnly({ ...acceptance, MADHOUSE_PUBLIC_JOINING_ENABLED: "true" }), false);
  assert.equal(madhousePublicJoiningEnabled({ ...acceptance, MADHOUSE_PUBLIC_JOINING_ENABLED: "true" }), true);
});

test("Madhouse OTP uses the verified Madhouse sender identity and dedicated SMTP profile", () => {
  const route = readFileSync("app/api/public/madhouse/join/otp/route.ts", "utf8");
  const actions = readFileSync("app/club/join/actions.ts", "utf8");
  const page = readFileSync("app/join/[clubSlug]/page.tsx", "utf8");
  assert.match(route, /R12_EMAIL_PROVIDER !== "smtp"/);
  assert.match(route, /madhousePublicJoiningMode\(\) === "preview" && !isMadhousePublicJoiningTestRecipient/);
  assert.match(route, /sender: "apparel"/);
  assert.match(route, /senderName: "Madhouse Gym"/);
  assert.match(route, /replyTo: \{ address: "contact@madhousegym\.online", name: "Madhouse Gym" \}/);
  assert.match(actions, /club_start_madhouse_public_joining/);
  assert.match(actions, /madhousePublicJoiningAcceptanceOnly\(\).*MADHOUSE_DAY_PASS_ACCEPTANCE_RECIPIENT/);
  assert.match(actions, /context\.checkout_kind !== "day_pass"[\s\S]*context\.upfront_amount_minor !== 500/);
  assert.match(actions, /Direct Debit and recurring collection are disabled during Day Pass acceptance/);
  assert.match(actions, /membershipTermsVersion !== publicMadhouseAgreement\.version/);
  assert.match(actions, /madhousePublicJoiningMode\(\) === "production" && configuredMode !== "live"/);
  assert.match(actions, /organisation\.id !== madhousePublicJoiningOrganisationId\(\)/);
  assert.match(page, /acceptanceOnly && !acceptanceUserAllowed/);
  assert.match(page, /product\.priceMinor === 500 && product\.durationDays === 1/);
  assert.match(page, /Online joining is currently unavailable/);
});

test("Production joining OTP is restricted to the one acceptance recipient", () => {
  const route = readFileSync("app/api/public/madhouse/join/otp/route.ts", "utf8");
  assert.match(route, /madhousePublicJoiningAcceptanceOnly\(\) && email !== MADHOUSE_DAY_PASS_ACCEPTANCE_RECIPIENT/);
});
