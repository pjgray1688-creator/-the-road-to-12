import test from "node:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { renderNotification } from "../lib/notification-templates";

const acceptedTerms = "TEST ONLY — complete agreement fixture.\nThis synthetic text is only used by a local template test.";
const acceptedDigest = createHash("sha256").update(acceptedTerms, "utf8").digest("hex");

test("Madhouse paid-join welcome includes payment detail and the complete exact accepted agreement", () => {
  const message = renderNotification({ templateKey: "madhouse_join_welcome", payload: {
    name: "Casey", productName: "Standard", checkoutKind: "monthly_recurring", amountMinor: 4900,
    firstPeriodMinor: 2700, joiningFeeMinor: 2200, currency: "GBP", membershipStartsAt: "2026-12-13T10:00:00.000Z",
    nextPaymentAt: "2027-01-13T10:00:00.000Z", termsVersion: "TEST-ONLY-1", termsAcceptedAt: "2026-12-13T10:00:00.000Z",
    termsUrl: "https://preview.example/join/test", termsContent: acceptedTerms, termsSha256: acceptedDigest,
    privacyNoticeUrl: "https://madhousegym.online/privacy", accessUrl: "/member-hub/access",
  } });
  assert.equal(message.subject, "Welcome to Madhouse Gym — Standard confirmed");
  assert.equal(message.termsValid, true);
  assert.match(message.text, /£49\.00/);
  assert.match(message.text, /Joining fee: £22\.00/);
  assert.match(message.text, /First monthly membership payment: £27\.00/);
  assert.match(message.text, /Monthly renewal: £27\.00/);
  assert.match(message.text, /Next payment due:/);
  assert.match(message.text, /Stripe will send the payment receipt/);
  assert.match(message.text, /digital access credential/);
  assert.match(message.text, /https:\/\/apps\.apple\.com\/gb\/app\/r12\/id6826376621/);
  assert.match(message.text, /https:\/\/play\.google\.com\/store\/apps\/details\?id=live\.r12\.training/);
  assert.match(message.text, /https:\/\/madhousegym\.online\/privacy/);
  assert.match(message.text, /R12 Terms of Use/);
  assert.match(message.text, /TEST ONLY — complete agreement fixture\./);
  assert.match(message.text, new RegExp(acceptedDigest));
  assert.match(message.html, /href="https:\/\/apps\.apple\.com\/gb\/app\/r12\/id6826376621"/);
  assert.match(message.html, /href="https:\/\/play\.google\.com\/store\/apps\/details\?id=live\.r12\.training"/);
  assert.match(message.html, /href="https:\/\/madhousegym\.online\/privacy"/);
  assert.match(message.html, /TEST ONLY — complete agreement fixture\./);
  assert.equal(message.sender, "apparel");
  assert.equal(message.senderAddress, "contact@madhousegym.online");
  assert.equal(message.senderName, "Madhouse Gym");
  assert.deepEqual(message.replyTo, { name: "Madhouse Gym", address: "contact@madhousegym.online" });
  const pass = renderNotification({ templateKey: "madhouse_join_welcome", payload: {
    name: "Casey", productName: "Day Pass", checkoutKind: "day_pass", amountMinor: 500,
    currency: "GBP", membershipEndsAt: "2026-12-14T10:00:00.000Z", termsVersion: "TEST-ONLY-1",
    termsAcceptedAt: "2026-12-13T10:00:00.000Z", termsContent: acceptedTerms, termsSha256: acceptedDigest,
    privacyNoticeUrl: "https://madhousegym.online/privacy", accessUrl: "/member-hub/access",
  } });
  assert.match(pass.text, /Your pass credential is available now from your authenticated access page: https:\/\/app\.r12\.live\/member-hub\/access/);
  assert.match(pass.html, /authenticated access page/);
});

test("welcome preview reports missing terms clearly and failsafe validation rejects a changed snapshot", () => {
  const migration = readFileSync("supabase/migrations/2027-03-27-production-madhouse-join-agreement-email-snapshots.sql", "utf8");
  const worker = readFileSync("app/api/internal/notification-worker/route.ts", "utf8");
  const preview = renderNotification({ templateKey: "madhouse_join_welcome", payload: { name: "Alex", testMode: true } });
  assert.equal(preview.termsValid, false);
  assert.match(preview.text, /not attached to this test preview/);
  assert.match(preview.html, /AGREEMENT DELIVERY — TEST PREVIEW ONLY/);
  assert.match(worker, /madhouse_join_agreement_snapshot_invalid/);
  assert.match(worker, /digest !== expectedDigest/);
  assert.match(migration, /create trigger club_madhouse_agreement_snapshot_immutable/);
  assert.match(migration, /'madhouse-join-welcome:'\|\|new\.id/);
});
