import assert from "node:assert/strict";
import test from "node:test";
import { findStripeIdentityCandidates, processStripeApprovalBatch, stripeBulkEligibility, stripeFailedApprovalRecords } from "../lib/stripe-customer-matching.ts";

const provider = (metadata: Record<string, string> = {}) => ({ account: "madhouse_products_services" as const,
  providerCustomerReference: "cus_123", name: "Sam Example", email: "sam@example.test", phone: null, metadata });

test("Stripe matching uses corroborated identity and a verified Carlton branch hint", () => {
  const result = findStripeIdentityCandidates(provider({ BranchId: "42925", PaymentGatewayId: "2668" }), [{
    customerId: "00000000-0000-4000-8000-000000000001", displayName: "Sam Example", email: "SAM@example.test", phone: null,
    preferredLocation: "Madhouse Gym Carlton", sourceRows: [{ fullName: "Sam Example", email: "sam@example.test",
      explicitMemberId: null, membershipNumber: "123", legacyReference: "legacy-123", homeLocation: "Carlton", householdReference: null, payerReference: null }],
  }]);
  assert.equal(result.length, 1);
  assert.equal(result[0].venueCorroborated, true);
  assert.equal(result[0].matchBasis, "imported_provider_references");
  assert.ok(result[0].evidence.includes("venue matches provider BranchId"));
  assert.deepEqual(result[0].sourceIdentifiers, ["source membership number 123", "Club Manager legacy reference legacy-123"]);
});

test("membership numbers are not treated as MemberId, and household payer matches remain flagged", () => {
  const result = findStripeIdentityCandidates(provider({ MemberId: "123" }), [{
    customerId: "00000000-0000-4000-8000-000000000002", displayName: "Sam Example", email: "sam@example.test", phone: null,
    preferredLocation: null, sourceRows: [{ fullName: "Sam Example", email: "sam@example.test", explicitMemberId: null,
      membershipNumber: "123", legacyReference: "123", homeLocation: null, householdReference: "house-1", payerReference: "payer-1" }],
  }]);
  assert.equal(result.length, 1);
  assert.equal(result[0].matchBasis, "imported_provider_references");
  assert.equal(result[0].householdPayerReview, true);
  assert.ok(!result[0].evidence.some(value => value.includes("MemberId")));
});

test("shared emails and incomplete provider identifiers cannot create a false exact match", () => {
  const result = findStripeIdentityCandidates(provider({ MemberId: "membership-7" }), [
    { customerId: "00000000-0000-4000-8000-000000000003", displayName: "Sam Example", email: "sam@example.test", phone: null, preferredLocation: null,
      sourceRows: [{ fullName: "Different Source Name", email: "sam@example.test", explicitMemberId: null, membershipNumber: "membership-7", legacyReference: null, homeLocation: null, householdReference: null, payerReference: null }] },
    { customerId: "00000000-0000-4000-8000-000000000004", displayName: "Other Person", email: "sam@example.test", phone: null, preferredLocation: null, sourceRows: [] },
  ]);
  assert.equal(result.length, 1);
  assert.equal(result[0].ambiguous, true);
});

test("normalized phone agreement is retained as corroborating evidence without replacing name and email", () => {
  const row = { customerId: "00000000-0000-4000-8000-000000000005", displayName: "Sam Example", email: "sam@example.test",
    phone: "+44 (7700) 900123", preferredLocation: null, sourceRows: [{ fullName: "Sam Example", email: "sam@example.test",
      explicitMemberId: null, membershipNumber: null, legacyReference: null, homeLocation: null, householdReference: null, payerReference: null }] };
  const match = findStripeIdentityCandidates({ ...provider(), phone: "07700 900123" }, [row]);
  assert.equal(match.length, 1);
  assert.ok(match[0].evidence.includes("provider and R12 phone numbers match"));
  assert.equal(findStripeIdentityCandidates({ ...provider({ MemberId: "not-present" }), email: null, phone: row.phone }, [row]).length, 0,
    "phone alone cannot identify a customer");
});

test("bulk approval requires unique independent evidence and excludes household or ambiguous identities", () => {
  const source = { customerId: "00000000-0000-4000-8000-000000000006", displayName: "Sam Example", email: "sam@example.test", phone: null,
    preferredLocation: null, sourceRows: [{ fullName: "Sam Example", email: "sam@example.test", explicitMemberId: null,
      membershipNumber: null, legacyReference: null, homeLocation: null, householdReference: null, payerReference: null }] };
  const exact = findStripeIdentityCandidates(provider(), [source]);
  assert.equal(stripeBulkEligibility(exact).eligible, true);
  assert.equal(stripeBulkEligibility(exact.slice(0, 0)).eligible, false);
  assert.equal(stripeBulkEligibility([{ ...exact[0], ambiguous: true }]).eligible, false);
  assert.equal(stripeBulkEligibility([{ ...exact[0], householdPayerReview: true }]).eligible, false);
  assert.equal(stripeBulkEligibility([{ ...exact[0], evidence: ["exact normalized email"] }]).eligible, false);
});

test("synthetic bulk batches report each outcome and return only failed identities for retry", async () => {
  const fixtures = ["cus_a", "cus_b", "cus_c"].map((providerCustomerReference, index) => ({
    account: "madhouse_products_services" as const, providerCustomerReference, customerId: `customer-${index}`,
  }));
  const first = await processStripeApprovalBatch(fixtures, async row => {
    if (row.providerCustomerReference === "cus_c") throw new Error("synthetic transport failure");
    return row.providerCustomerReference === "cus_a" ? { ok: true } : { ok: false, error: "synthetic conflict" };
  });
  assert.deepEqual(first.map(row => row.ok), [true, false, false]);
  const failed = stripeFailedApprovalRecords(fixtures, first);
  assert.deepEqual(failed.map(row => row.providerCustomerReference), ["cus_b", "cus_c"]);
  const retry = await processStripeApprovalBatch(failed, async () => ({ ok: true }));
  assert.deepEqual(retry.map(row => row.ok), [true, true]);
  await assert.rejects(() => processStripeApprovalBatch(Array.from({ length: 26 }, (_, index) => ({ providerCustomerReference: `cus_${index}` })), async () => ({ ok: true })), RangeError);
});
