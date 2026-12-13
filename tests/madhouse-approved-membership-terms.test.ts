import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { MADHOUSE_MEMBERSHIP_TERMS_CONTENT, MADHOUSE_MEMBERSHIP_TERMS_EFFECTIVE_DATE, MADHOUSE_MEMBERSHIP_TERMS_URL, MADHOUSE_MEMBERSHIP_TERMS_VERSION, MADHOUSE_PRIVACY_NOTICE_URL } from "../lib/madhouse-membership-terms-content";

test("approved Madhouse agreement metadata and URLs are exact", () => {
  assert.equal(MADHOUSE_MEMBERSHIP_TERMS_VERSION, "2026-12-14-v1");
  assert.equal(MADHOUSE_MEMBERSHIP_TERMS_EFFECTIVE_DATE, "14 December 2026");
  assert.equal(MADHOUSE_MEMBERSHIP_TERMS_URL, "https://madhousegym.online/terms");
  assert.equal(MADHOUSE_PRIVACY_NOTICE_URL, "https://madhousegym.online/privacy");
  assert.ok(MADHOUSE_MEMBERSHIP_TERMS_CONTENT.startsWith("# MADHOUSE GYM\n## Membership Terms and Conditions\n"));
  assert.ok(MADHOUSE_MEMBERSHIP_TERMS_CONTENT.endsWith("These terms do not affect statutory consumer rights."));
  assert.equal(MADHOUSE_MEMBERSHIP_TERMS_CONTENT.includes("END OF APPROVED MEMBERSHIP TERMS"), false);
});

test("complete approved terms preserve the under-18 supervision and security provisions", () => {
  assert.ok(MADHOUSE_MEMBERSHIP_TERMS_CONTENT.includes("all members under the age of 18 must be accompanied and supervised by a responsible adult aged 18 or over throughout their visit during unstaffed hours."));
  assert.ok(MADHOUSE_MEMBERSHIP_TERMS_CONTENT.includes("The supervising adult must be authorised to access the gym and must remain present throughout the visit."));
  assert.ok(MADHOUSE_MEMBERSHIP_TERMS_CONTENT.includes("Members who are the last person to leave, or reasonably believe they are the last person leaving the gym, must take particular care to ensure the premises are secure."));
  assert.ok(MADHOUSE_MEMBERSHIP_TERMS_CONTENT.includes("Cancelling a payment instruction with your bank does not, by itself, cancel your membership agreement."));
});

test("approved agreement stays below immutable snapshot byte limit and has a stable UTF-8 digest", () => {
  assert.ok(Buffer.byteLength(MADHOUSE_MEMBERSHIP_TERMS_CONTENT, "utf8") <= 60_000);
  assert.equal(createHash("sha256").update(MADHOUSE_MEMBERSHIP_TERMS_CONTENT, "utf8").digest("hex"), "58d52ea0598cc1ced6d38ce1305f1b9d8a5b8b522bcbdda1284271d77f2fe011");
});
