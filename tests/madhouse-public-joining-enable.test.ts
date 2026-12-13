import test from "node:test";
import assert from "node:assert/strict";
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
