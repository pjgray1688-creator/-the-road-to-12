import test from "node:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { readMadhouseMembershipAgreement } from "../lib/madhouse-membership-agreement";

test("public joining requires a versioned HTTPS membership agreement", () => {
  assert.deepEqual(readMadhouseMembershipAgreement({ MADHOUSE_MEMBERSHIP_TERMS_VERSION: "approved-v1", MADHOUSE_MEMBERSHIP_TERMS_URL: "https://terms.example.test/madhouse", MADHOUSE_PRIVACY_NOTICE_URL: "https://terms.example.test/privacy" }), {
    version: "approved-v1", url: "https://terms.example.test/madhouse", testOnly: false, privacyNoticeUrl: "https://terms.example.test/privacy",
  });
  assert.equal(readMadhouseMembershipAgreement({ MADHOUSE_MEMBERSHIP_TERMS_VERSION: "v1", MADHOUSE_MEMBERSHIP_TERMS_URL: "http://terms.example.test/madhouse" }), null);
  assert.equal(readMadhouseMembershipAgreement({ MADHOUSE_MEMBERSHIP_TERMS_VERSION: "v1", MADHOUSE_MEMBERSHIP_TERMS_URL: "https://user:pass@terms.example.test/madhouse" }), null);
  assert.equal(readMadhouseMembershipAgreement({ MADHOUSE_MEMBERSHIP_TERMS_URL: "https://terms.example.test/madhouse" }), null);
  assert.deepEqual(readMadhouseMembershipAgreement({ MADHOUSE_PUBLIC_JOINING_ENABLED: "true", VERCEL_ENV: "preview", VERCEL_URL: "r12-preview-example.vercel.app", MADHOUSE_PRIVACY_NOTICE_URL: "https://privacy.example.test/madhouse" }), {
    version: "TEST-ONLY-1", url: "https://r12-preview-example.vercel.app/join/madhouse-test-agreement", testOnly: true, privacyNoticeUrl: "https://privacy.example.test/madhouse",
  });
  assert.equal(readMadhouseMembershipAgreement({ MADHOUSE_MEMBERSHIP_TERMS_VERSION: "TEST-ONLY-1", MADHOUSE_MEMBERSHIP_TERMS_URL: "https://r12-preview-example.vercel.app/join/madhouse-test-agreement", VERCEL_ENV: "preview" })?.testOnly, true);
  assert.deepEqual(readMadhouseMembershipAgreement({ MADHOUSE_PUBLIC_JOINING_ENABLED: "true", VERCEL_ENV: "preview", VERCEL_URL: "deployment-id.vercel.app", R12_APP_BASE_URL: "https://stable-preview.vercel.app" }), {
    version: "TEST-ONLY-1", url: "https://stable-preview.vercel.app/join/madhouse-test-agreement", testOnly: true, privacyNoticeUrl: null,
  });
  assert.equal(readMadhouseMembershipAgreement({ MADHOUSE_PUBLIC_JOINING_ENABLED: "true", VERCEL_ENV: "preview", R12_APP_BASE_URL: "https://evil.example" }), null);
  assert.equal(readMadhouseMembershipAgreement({ MADHOUSE_MEMBERSHIP_TERMS_VERSION: "v1", MADHOUSE_MEMBERSHIP_TERMS_URL: "https://terms.example.test/madhouse", MADHOUSE_PRIVACY_NOTICE_URL: "http://privacy.example.test/madhouse" })?.privacyNoticeUrl, null);
  assert.equal(readMadhouseMembershipAgreement({ MADHOUSE_PUBLIC_JOINING_ENABLED: "true", VERCEL_ENV: "production" }), null);
  assert.equal(readMadhouseMembershipAgreement({ MADHOUSE_MEMBERSHIP_TERMS_VERSION: "TEST-ONLY-1", MADHOUSE_MEMBERSHIP_TERMS_URL: "https://app.r12.live/join/madhouse-test-agreement", VERCEL_ENV: "production" }), null);
  assert.equal(readMadhouseMembershipAgreement({ MADHOUSE_MEMBERSHIP_TERMS_VERSION: "approved-v1", MADHOUSE_MEMBERSHIP_TERMS_URL: "https://terms.example.test/madhouse", VERCEL_ENV: "production" })?.testOnly, false);
});

test("agreement and privacy acceptance migration stays isolated from Production releases", () => {
  const migrationPath = "supabase/migrations/2027-03-20-madhouse-membership-agreement-acceptance.sql";
  const manifest = readFileSync("supabase/deployment/2027-03-20-madhouse-public-joining-isolated.txt", "utf8");
  const production = readFileSync("supabase/deployment/2026-12-03-madhouse-final-release-migrations.txt", "utf8");
  const migration = readFileSync(migrationPath, "utf8");
  const digest = createHash("sha256").update(migration).digest("hex");
  assert.match(manifest, new RegExp(migrationPath.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  assert.match(manifest, new RegExp(`sha256 ${digest}`));
  assert.doesNotMatch(production, /2027-03-20-madhouse-public-joining/);
  assert.match(migration, /membership_terms_version/);
  assert.match(migration, /privacy_notice_url/);
  assert.match(migration, /madhouse-join-welcome:/);
});
