import { test } from "node:test";
import assert from "node:assert/strict";
import { effectiveMemberShopCategory, MEMBER_SHOP_CATEGORIES } from "../lib/club-product-taxonomy";
import { renderMadhouseTransformationPayPalRequestEmail } from "../lib/madhouse-transformation-email";

test("Madhouse programme product is discoverable in the dedicated Programmes filter", () => {
  assert.ok(MEMBER_SHOP_CATEGORIES.includes("Programmes"));
  assert.equal(effectiveMemberShopCategory({ name: "Madhouse 10 Week Transformation Programme", category: "Programmes" }), "Programmes");
});

test("manual PayPal request email preserves quote and safely renders member data", () => {
  const email = renderMadhouseTransformationPayPalRequestEmail({ memberName: "A <Member>", memberEmail: "member@example.com", intakeCode: "madhouse-10-week-2027", amountMinor: 32500, reference: "MH-P3-ABC123" });
  assert.match(email.subject, /MH-P3-ABC123/);
  assert.match(email.text, /£325\.00/);
  assert.match(email.text, /madhouse-10-week-2027/);
  assert.match(email.html, /A &lt;Member&gt;/);
  assert.doesNotMatch(email.html, /<Member>/);
  assert.match(email.text, /No payment has been collected/);
});
