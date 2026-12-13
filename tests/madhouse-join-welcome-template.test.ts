import test from "node:test";
import assert from "node:assert/strict";
import { renderNotification } from "../lib/notification-templates";

test("Madhouse paid-join email includes verified product, renewal and accepted agreement details", () => {
  const previousFrom = process.env.MADHOUSE_APPAREL_EMAIL_FROM;
  process.env.MADHOUSE_APPAREL_EMAIL_FROM = "contact@madhousegym.online";
  const message = renderNotification({ templateKey: "madhouse_join_welcome", payload: {
    name: "Casey", productName: "Sandbox monthly membership", checkoutKind: "monthly_recurring", amountMinor: 4900,
    firstPeriodMinor: 3900, joiningFeeMinor: 1000, currency: "GBP", membershipStartsAt: "2027-03-20T10:00:00.000Z",
    termsVersion: "TEST-ONLY-1", termsAcceptedAt: "2027-03-20T10:00:00.000Z", termsUrl: "https://preview.example/join/madhouse-test-agreement",
  } });
  assert.equal(message.subject, "Welcome to Madhouse — your membership is confirmed");
  assert.match(message.text, /£49\.00/);
  assert.match(message.text, /£39\.00 monthly/);
  assert.match(message.text, /TEST-ONLY-1/);
  assert.match(message.text, /https:\/\/preview\.example\/join\/madhouse-test-agreement/);
  assert.match(message.text, /already linked to your account/);
  assert.match(message.text, /https:\/\/apps\.apple\.com\/us\/app\/r12\/id6826376621/);
  assert.match(message.text, /https:\/\/play\.google\.com\/store\/apps\/details\?id=live\.r12\.training/);
  assert.match(message.html, /href="https:\/\/apps\.apple\.com\/us\/app\/r12\/id6826376621"/);
  assert.match(message.html, /href="https:\/\/play\.google\.com\/store\/apps\/details\?id=live\.r12\.training"/);
  assert.equal(message.sender, "apparel");
  assert.equal(message.senderAddress, "contact@madhousegym.online");
  assert.equal(message.senderName, "Madhouse Gym");
  assert.deepEqual(message.replyTo, { name: "Madhouse Gym", address: "contact@madhousegym.online" });
  if (previousFrom === undefined) delete process.env.MADHOUSE_APPAREL_EMAIL_FROM;
  else process.env.MADHOUSE_APPAREL_EMAIL_FROM = previousFrom;
});
