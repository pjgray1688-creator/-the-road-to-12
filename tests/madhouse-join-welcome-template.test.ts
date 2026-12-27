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
    name: "Casey", productName: "Gym Day Pass", checkoutKind: "day_pass", amountMinor: 500,
    currency: "GBP", membershipStartsAt: "2026-12-13T10:00:00.000Z", membershipEndsAt: "2026-12-14T10:00:00.000Z",
    eligibleVenues: ["Rotherham", "Carlton"], termsVersion: "TEST-ONLY-1",
    termsAcceptedAt: "2026-12-13T10:00:00.000Z", termsContent: acceptedTerms, termsSha256: acceptedDigest,
    privacyNoticeUrl: "https://madhousegym.online/privacy", accessUrl: "/member-hub/access",
  } });
  assert.equal(pass.subject, "Your Madhouse Gym Day Pass is confirmed");
  assert.match(pass.text, /Payment received today: £5\.00/);
  assert.match(pass.text, /Pass starts: Sunday, 13 December 2026/);
  assert.match(pass.text, /Pass expires: Monday, 14 December 2026/);
  assert.match(pass.text, /eligible at Rotherham and Carlton/);
  assert.match(pass.text, /one-off pass is valid/);
  assert.match(pass.text, /buy another Day Pass or Week Pass from the Member app without registering again/);
  assert.match(pass.text, /R12 digital doors are not active yet/);
  assert.match(pass.text, /Open the secure access page while signed in to view the current pass credential/);
  assert.match(pass.html, /Day Pass is confirmed/);
  assert.match(pass.html, /Payment received today: £5\.00/);
  assert.match(pass.html, /Pass starts: Sunday, 13 December 2026/);
  assert.match(pass.html, /Pass expires: Monday, 14 December 2026/);
  assert.match(pass.html, /Rotherham and Carlton/);
  assert.match(pass.html, /buy another Day Pass or Week Pass from the Member app without registering again/);
  assert.match(pass.html, /R12 digital doors are not active yet/);

  const weekPass = renderNotification({ templateKey: "madhouse_join_welcome", payload: {
    name: "Casey", productName: "Gym Week Pass", checkoutKind: "week_pass", amountMinor: 1200,
    currency: "GBP", membershipStartsAt: "2026-12-13T10:00:00.000Z", membershipEndsAt: "2026-12-20T10:00:00.000Z",
    eligibleVenues: ["Rotherham", "Carlton"], termsVersion: "TEST-ONLY-1", termsAcceptedAt: "2026-12-13T10:00:00.000Z",
    termsContent: acceptedTerms, termsSha256: acceptedDigest, privacyNoticeUrl: "https://madhousegym.online/privacy",
    accessUrl: "/member-hub/access",
  } });
  assert.equal(weekPass.subject, "Your Madhouse Gym Week Pass is confirmed");
  assert.match(weekPass.text, /Payment received today: £12\.00/);
  assert.match(weekPass.text, /Pass expires: Sunday, 20 December 2026/);
  assert.match(weekPass.html, /Week Pass is confirmed/);
  assert.match(weekPass.html, /Payment received today: £12\.00/);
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
  assert.match(worker, /renderNotification\(\{ templateKey: row\.template_key, payload \}\)/);
});

test("temporary key-box instructions are included only for Rotherham new-member welcomes", () => {
  const common = { name: "Alex", productName: "Standard", checkoutKind: "monthly_recurring", amountMinor: 2700, currency: "GBP" };
  const rotherham = renderNotification({ templateKey: "madhouse_join_welcome", payload: { ...common, venueName: "Rotherham", temporaryKeyboxCode: "123456" } });
  assert.match(rotherham.text, /new electronic door system is not yet operational/);
  assert.match(rotherham.text, /Rotherham, use the key box code: 123456/);
  assert.match(rotherham.text, /lighting instructions, message the Madhouse Gym Facebook page; messages go directly to Keenan/);
  assert.match(rotherham.html, /key box code: 123456/);

  const carlton = renderNotification({ templateKey: "madhouse_join_welcome", payload: { ...common, venueName: "Carlton", temporaryKeyboxCode: "123456" } });
  assert.doesNotMatch(carlton.text, /123456|key box code/);
  assert.doesNotMatch(carlton.html, /123456|key box code/);
});

test("pass email venue scope comes from active locations in the purchased product's persisted entitlements", () => {
  const migration = readFileSync("supabase/migrations/2026-12-14-madhouse-pass-confirmation-venues.sql", "utf8");
  const manifest = readFileSync("supabase/deployment/2026-12-13-consolidated-production-release-manifest.md", "utf8");
  const checksum = createHash("sha256").update(migration).digest("hex");
  assert.match(migration, /where l\.organisation_id=new\.organisation_id and l\.active/);
  assert.match(migration, /g\.entitlement_key='gym_access'/);
  assert.match(migration, /g\.scope in \('organisation','future_locations'\)/);
  assert.match(migration, /e\.entitlement_key='gym_access'/);
  assert.match(migration, /e\.scope in \('organisation','future_locations'\)/);
  assert.ok(migration.indexOf('from public.club_entitlement_grants') < migration.indexOf('from public.club_product_entitlements'));
  assert.match(migration, /if not exists\(select 1 from public\.club_entitlement_grants g where g\.organisation_id=new\.organisation_id[\s\S]*g\.entitlement_key='gym_access'\) then/);
  assert.match(migration, /'eligibleVenues',to_jsonb\(v_venues\)/);
  assert.doesNotMatch(migration, /pin|qr_code|secret/i);
  assert.ok(manifest.includes(`2026-12-14-madhouse-pass-confirmation-venues.sql','${checksum}'`));
});
