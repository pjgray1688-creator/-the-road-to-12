import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { madhouseJoinResumeStep } from "../lib/madhouse-join-resume";

test("an incomplete application with no Stripe attempt returns to agreement and detail review", () => {
  assert.equal(madhouseJoinResumeStep({ status: "payment_required", upfront_payment_state: "unavailable", stripe_checkout_ready: false }), "details");
});

test("an existing Stripe attempt and a confirmed first payment retain their payment recovery stage", () => {
  assert.equal(madhouseJoinResumeStep({ status: "payment_pending", upfront_payment_state: "pending", stripe_checkout_ready: true }), "payment");
  assert.equal(madhouseJoinResumeStep({ status: "payment_required", upfront_payment_state: "confirmed", stripe_checkout_ready: false }), "payment");
});

test("active applications resume at success and a new visitor starts at products", () => {
  assert.equal(madhouseJoinResumeStep({ status: "active" }), "success");
  assert.equal(madhouseJoinResumeStep(null), "products");
});

test("Madhouse Stripe checkout verifies exact agreement, snapshot, current screening, and both Couples holders first", async () => {
  const actions = await readFile(new URL("../app/club/join/actions.ts", import.meta.url), "utf8");
  const component = await readFile(new URL("../components/madhouse-public-join.tsx", import.meta.url), "utf8");
  assert.match(actions, /verifyMadhouseJoinCheckoutEvidence\(requestId, joiningUser\.user\.id\)/);
  assert.match(actions, /club_record_madhouse_join_agreement_snapshot/);
  assert.match(actions, /agreement_content !== agreement\.content/);
  assert.match(actions, /club_madhouse_health_screening_records/);
  assert.match(actions, /club_madhouse_join_coparticipants/);
  assert.match(component, /madhouseJoinResumeStep\(initialState\)/);
  assert.match(component, /initialState\s*\?\s*products\.find\(item => item\.name === initialState\.product_name\)/);
});
