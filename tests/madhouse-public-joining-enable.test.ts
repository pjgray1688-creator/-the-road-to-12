import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { isMadhousePublicJoiningTestRecipient, madhousePublicJoiningEnabled, madhousePublicJoiningMode, madhousePublicJoiningOrganisationId } from "../lib/madhouse-public-joining";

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
  assert.match(actions, /membershipTermsVersion !== publicMadhouseAgreement\.version/);
  assert.match(actions, /madhousePublicJoiningMode\(\) === "production" && configuredMode !== "live"/);
  assert.match(actions, /organisation\.id !== madhousePublicJoiningOrganisationId\(\)/);
  const unavailable = page.indexOf('if (slug === "madhouse-gym" && !madhousePublicJoiningEnabled()) return <AppShell');
  assert.ok(unavailable > 0 && unavailable < page.indexOf('supabase.rpc("club_list_joinable_memberships"'));
  assert.match(page, /Online joining is currently unavailable/);
});
