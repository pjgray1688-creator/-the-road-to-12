import assert from "node:assert/strict";
import test from "node:test";
import { isPreviewEmailRecipientAllowed } from "../lib/preview-email-recipient-guard";

test("preview email egress is restricted to the explicit approved allowlist", () => {
  const env = { VERCEL_ENV: "preview", R12_EMAIL_TEST_RECIPIENTS: "peter@r12.live, contact@madhousegym.online" };
  assert.equal(isPreviewEmailRecipientAllowed("PETER@R12.LIVE", env), true);
  assert.equal(isPreviewEmailRecipientAllowed("contact@madhousegym.online", env), true);
  assert.equal(isPreviewEmailRecipientAllowed("unapproved@example.com", env), false);
  assert.equal(isPreviewEmailRecipientAllowed("peter@r12.live", { VERCEL_ENV: "preview" }), false);
  assert.equal(isPreviewEmailRecipientAllowed("", env), false);
  assert.equal(isPreviewEmailRecipientAllowed("member@example.com", { VERCEL_ENV: "production" }), true);
});
