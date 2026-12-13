import test from "node:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { readMadhouseMembershipAgreement } from "../lib/madhouse-membership-agreement";

const content = "Approved Madhouse membership terms, version 2026-12.\nComplete approved text.";
const digest = createHash("sha256").update(content, "utf8").digest("hex");

test("public joining requires the complete versioned agreement text, HTTPS reference and privacy notice", () => {
  const agreement = readMadhouseMembershipAgreement({ MADHOUSE_MEMBERSHIP_TERMS_VERSION: "approved-v1", MADHOUSE_MEMBERSHIP_TERMS_URL: "https://terms.example.test/madhouse", MADHOUSE_MEMBERSHIP_TERMS_CONTENT: content, MADHOUSE_PRIVACY_NOTICE_URL: "https://terms.example.test/privacy" });
  assert.deepEqual(agreement, { version: "approved-v1", url: "https://terms.example.test/madhouse", content, contentSha256: digest, testOnly: false, privacyNoticeUrl: "https://terms.example.test/privacy" });
  assert.equal(readMadhouseMembershipAgreement({ MADHOUSE_MEMBERSHIP_TERMS_VERSION: "approved-v1", MADHOUSE_MEMBERSHIP_TERMS_URL: "https://terms.example.test/madhouse", MADHOUSE_PRIVACY_NOTICE_URL: "https://terms.example.test/privacy" }), null);
  assert.equal(readMadhouseMembershipAgreement({ MADHOUSE_MEMBERSHIP_TERMS_VERSION: "v1", MADHOUSE_MEMBERSHIP_TERMS_URL: "http://terms.example.test/madhouse", MADHOUSE_MEMBERSHIP_TERMS_CONTENT: content }), null);
  assert.equal(readMadhouseMembershipAgreement({ MADHOUSE_MEMBERSHIP_TERMS_VERSION: "v1", MADHOUSE_MEMBERSHIP_TERMS_URL: "https://user:pass@terms.example.test/madhouse", MADHOUSE_MEMBERSHIP_TERMS_CONTENT: content }), null);
  assert.equal(readMadhouseMembershipAgreement({ MADHOUSE_MEMBERSHIP_TERMS_URL: "https://terms.example.test/madhouse", MADHOUSE_MEMBERSHIP_TERMS_CONTENT: content }), null);
  assert.equal(readMadhouseMembershipAgreement({ MADHOUSE_MEMBERSHIP_TERMS_VERSION: "v1", MADHOUSE_MEMBERSHIP_TERMS_URL: "https://terms.example.test/madhouse", MADHOUSE_MEMBERSHIP_TERMS_CONTENT: "  " }), null);
  assert.equal(readMadhouseMembershipAgreement({ MADHOUSE_MEMBERSHIP_TERMS_VERSION: "v1", MADHOUSE_MEMBERSHIP_TERMS_URL: "https://terms.example.test/madhouse", MADHOUSE_MEMBERSHIP_TERMS_CONTENT: "x".repeat(60_001) }), null);
});

test("a test agreement is explicit and Preview-only; there is no generated or Production placeholder", () => {
  const preview = readMadhouseMembershipAgreement({ MADHOUSE_MEMBERSHIP_TERMS_VERSION: "TEST-ONLY-1", MADHOUSE_MEMBERSHIP_TERMS_URL: "https://r12-preview.example/join/madhouse-test-agreement", MADHOUSE_MEMBERSHIP_TERMS_CONTENT: "TEST ONLY — not contractual terms", MADHOUSE_PRIVACY_NOTICE_URL: "https://privacy.example.test/madhouse", VERCEL_ENV: "preview" });
  assert.equal(preview?.testOnly, true);
  assert.equal(preview?.content, "TEST ONLY — not contractual terms");
  assert.equal(readMadhouseMembershipAgreement({ MADHOUSE_PUBLIC_JOINING_ENABLED: "true", VERCEL_ENV: "preview", VERCEL_URL: "deployment-id.vercel.app", R12_APP_BASE_URL: "https://stable-preview.vercel.app" }), null);
  assert.equal(readMadhouseMembershipAgreement({ MADHOUSE_MEMBERSHIP_TERMS_VERSION: "TEST-ONLY-1", MADHOUSE_MEMBERSHIP_TERMS_URL: "https://app.r12.live/join/madhouse-test-agreement", MADHOUSE_MEMBERSHIP_TERMS_CONTENT: "test text", VERCEL_ENV: "production" }), null);
  assert.equal(readMadhouseMembershipAgreement({ MADHOUSE_MEMBERSHIP_TERMS_VERSION: "approved-v1", MADHOUSE_MEMBERSHIP_TERMS_URL: "https://terms.example.test/madhouse", MADHOUSE_MEMBERSHIP_TERMS_CONTENT: content, VERCEL_ENV: "production" })?.testOnly, false);
});

test("agreement acceptance is bound to the exact accepted content and queued welcome snapshot is immutable", () => {
  const migrationPath = "supabase/migrations/2027-03-27-production-madhouse-join-agreement-email-snapshots.sql";
  const migration = readFileSync(migrationPath, "utf8");
  const consolidated = readFileSync("supabase/deployment/2026-12-13-consolidated-production-release-manifest.md", "utf8");
  const actions = readFileSync("app/club/join/actions.ts", "utf8");
  const page = readFileSync("components/madhouse-public-join.tsx", "utf8");
  assert.match(migration, /membership_terms_sha256/);
  assert.match(migration, /terms_accepted_at=case when membership_terms_version is distinct from btrim\(p_terms_version\)[\s\S]*membership_terms_sha256 is distinct from p_terms_sha256 then now\(\)/);
  assert.match(migration, /extensions\.digest\(convert_to\(p_agreement_content,'UTF8'\),'sha256'\)/);
  assert.match(migration, /create trigger club_madhouse_agreement_snapshot_immutable[\s\S]*before update or delete/);
  assert.match(migration, /unique \(organisation_id,join_request_id\)/);
  assert.match(migration, /auth\.role\(\) is distinct from 'service_role'/);
  assert.match(migration, /club_membership_join_requests_id_org_uq/);
  assert.match(migration, /'termsContent',v_agreement\.agreement_content/);
  assert.match(migration, /'termsSha256',v_agreement\.agreement_sha256/);
  assert.match(migration, /'termsAcceptedAt',v_agreement\.accepted_at/);
  assert.match(actions, /if \(!madhouseCustomerEmailAvailable\(\)\) return \{ ok: false, error: "Madhouse confirmation email is not ready/);
  assert.match(actions, /p_terms_sha256: publicMadhouseAgreement\.contentSha256/);
  assert.match(actions, /input\.membershipTermsSha256 !== publicMadhouseAgreement\.contentSha256/);
  assert.match(page, /membershipTermsSha256: membershipTerms\?\.contentSha256/);
  assert.match(actions, /club_record_madhouse_join_agreement_snapshot/);
  assert.match(page, /Read the complete Madhouse membership agreement/);
  assert.match(page, /membershipTerms\.content/);
  assert.match(consolidated, /2027-03-27-production-madhouse-join-agreement-email-snapshots\.sql/);
});
