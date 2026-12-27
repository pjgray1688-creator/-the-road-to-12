import test from "node:test";
import assert from "node:assert/strict";
import { boundedRetrySettlementDate, countDistinctMembershipSales, validateSecondCouplesApplicant, verifiedGoCardlessRetryDate } from "@/lib/madhouse-joining-safety";
import { MADHOUSE_READINESS_QUESTIONS } from "@/lib/madhouse-health-screening-content";

test("new member summary counts a shared membership once while its drill-down may list both holders", () => {
  const sales = [
    { membership_id: "couple-1", customer_id: "conor" },
    { membership_id: "couple-1", customer_id: "abi" },
    { membership_id: "single-2", customer_id: "jayden" },
    { customer_id: "no-activated-membership" },
  ];
  assert.equal(countDistinctMembershipSales(sales), 2);
});

test("second Couples applicant requires independent identity, all answers and advice acknowledgement", () => {
  const answers = Object.fromEntries(MADHOUSE_READINESS_QUESTIONS.map(question => [question.key, "no"]));
  const base = { firstName: "Abi", lastName: "Wright", email: "abi@example.test", payerEmail: "conor@example.test", phone: "07123456789", termsAccepted: true, answers, adviceAcknowledged: false };
  assert.equal(validateSecondCouplesApplicant(base), null);
  assert.match(validateSecondCouplesApplicant({ ...base, email: base.payerEmail }) ?? "", /own email/);
  assert.match(validateSecondCouplesApplicant({ ...base, answers: { ...answers, chest_discomfort: "yes" } }) ?? "", /acknowledge/);
  assert.match(validateSecondCouplesApplicant({ ...base, answers: { one: "no" } }) ?? "", /Complete every question/);
  assert.equal(validateSecondCouplesApplicant({ ...base, answers: { ...answers, chest_discomfort: "yes" }, adviceAcknowledged: true }), null);
});

test("GoCardless scheduled retry requires matching payment and mandate with active authority", () => {
  const valid = { eventRetryScheduled: true, paymentId: "PM123", currentPaymentId: "PM123", mandateId: "MD123", currentMandateId: "MD123", mandateStatus: "active", chargeDate: "2027-01-02" };
  assert.equal(verifiedGoCardlessRetryDate(valid), true);
  assert.equal(verifiedGoCardlessRetryDate({ ...valid, currentMandateId: "MDother" }), false);
  assert.equal(verifiedGoCardlessRetryDate({ ...valid, mandateStatus: "cancelled" }), false);
  assert.equal(verifiedGoCardlessRetryDate({ ...valid, chargeDate: undefined }), false);
  assert.equal(boundedRetrySettlementDate("2027-01-02"), "2027-01-07");
  assert.equal(boundedRetrySettlementDate("2027-02-31"), null);
});
