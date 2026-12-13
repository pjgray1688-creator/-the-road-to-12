import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { isMadhousePublicJoiningTestRecipient, madhousePublicJoiningEnabled } from "../lib/madhouse-public-joining";

test("Madhouse public joining is opt-in and cannot be enabled in Production", () => {
  assert.equal(madhousePublicJoiningEnabled({ NODE_ENV: "production", VERCEL_ENV: "production", MADHOUSE_PUBLIC_JOINING_ENABLED: "true" }), false);
  assert.equal(madhousePublicJoiningEnabled({ NODE_ENV: "production", VERCEL_ENV: "preview", MADHOUSE_PUBLIC_JOINING_ENABLED: "true", NEXT_PUBLIC_SUPABASE_URL: "https://cpfmddinellyohjcyefu.supabase.co" }), true);
  assert.equal(madhousePublicJoiningEnabled({ NODE_ENV: "production", VERCEL_ENV: "preview", MADHOUSE_PUBLIC_JOINING_ENABLED: "true", NEXT_PUBLIC_SUPABASE_URL: "https://production-project.supabase.co" }), false);
  assert.equal(madhousePublicJoiningEnabled({ NODE_ENV: "production", VERCEL_ENV: "preview", MADHOUSE_PUBLIC_JOINING_ENABLED: "true", NEXT_PUBLIC_SUPABASE_URL: "http://cpfmddinellyohjcyefu.supabase.co" }), false);
  assert.equal(madhousePublicJoiningEnabled({ NODE_ENV: "production", VERCEL_ENV: "preview" }), false);
  assert.equal(madhousePublicJoiningEnabled({ NODE_ENV: "development", MADHOUSE_PUBLIC_JOINING_ENABLED: "true", NEXT_PUBLIC_SUPABASE_URL: "https://cpfmddinellyohjcyefu.supabase.co" }), true);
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
  assert.match(route, /R12_EMAIL_PROVIDER !== "smtp"/);
  assert.match(route, /sender: "apparel"/);
  assert.match(route, /senderName: "Madhouse Gym"/);
  assert.match(route, /replyTo: \{ address: "contact@madhousegym\.online", name: "Madhouse Gym" \}/);
});
