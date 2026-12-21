import assert from "node:assert/strict";
import test from "node:test";
import { buildGoCardlessMandateOnlyCandidates, classifyGoCardlessMatches, groupGoCardlessProviderRecords, GoCardlessAccountReadError, normalizeGoCardlessImportSourceRow, normalizeGoCardlessPaymentSnapshot, normalizeGoCardlessPaymentSnapshotResult, prepareGoCardlessFinancialImport, readGoCardlessAccountConfig, resolveGoCardlessImportCustomerIdentity, retrieveGoCardlessAccountResources, type GoCardlessImportSourceRow, type GoCardlessLocalReference } from "../lib/gocardless-account-reconciliation";
import { identifyGoCardlessWebhookAccount } from "../lib/gocardless-account-webhooks";
import { isSyntheticGoCardlessPaymentEvent } from "../lib/gocardless-recurring";
import { createHmac } from "node:crypto";

const sampleLocal: GoCardlessLocalReference = {
  accountKey: "carlton",
  arrangementId: "arr-1", customerId: "club-customer-1", membershipId: "membership-1",
  providerCustomerReference: "CU-1", providerMandateReference: "MD-1", providerPaymentReferences: ["PM-1"],
  amountMinor: 1499, currency: "GBP", nextDueAt: "2026-12-01T00:00:00.000Z", state: "active",
};
const baseResource = (id: string, status: string) => ({
  id, status, customerId: null, mandateId: null, subscriptionId: null,
  amountMinor: null, currency: null, chargeDate: null,
});

test("GoCardless account credentials are separately scoped and fail closed", () => {
  const env = {
    GOCARDLESS_CARLTON_ACCESS_TOKEN: "carlton-token", GOCARDLESS_CARLTON_WEBHOOK_SECRET: "carlton-hook", GOCARDLESS_CARLTON_ENVIRONMENT: "live",
    GOCARDLESS_ROTHERHAM_ACCESS_TOKEN: "rotherham-token", GOCARDLESS_ROTHERHAM_WEBHOOK_SECRET: "rotherham-hook", GOCARDLESS_ROTHERHAM_ENVIRONMENT: "live",
    NODE_ENV: "test",
  } as NodeJS.ProcessEnv;
  assert.equal(readGoCardlessAccountConfig("carlton", env).token, "carlton-token");
  assert.equal(readGoCardlessAccountConfig("rotherham", env).token, "rotherham-token");
  assert.throws(() => readGoCardlessAccountConfig("carlton", { NODE_ENV: "test" } as NodeJS.ProcessEnv), /configuration is incomplete/);
});

test("read-only account retrieval follows provider cursors and returns only redacted resource fields", async () => {
  const names = ["customers", "mandates", "subscriptions", "payments"];
  const calls: string[] = [];
  const fetcher = (async (input: string | URL | Request) => {
    const url = new URL(String(input));
    calls.push(`${url.pathname}${url.search}`);
    const kind = url.pathname.split("/").pop()!;
    if (url.searchParams.has("after")) return Response.json({ [kind]: [{ id: `${kind}-2`, status: "active", links: { customer: "CU-2", mandate: "MD-2" }, email: "must-not-leak@example.test", metadata: { MemberNumber: "MEMBER-2", MembershipId: "RECORD-2" } }], meta: { cursors: { after: null } } });
    return Response.json({ [kind]: [{ id: `${kind}-1`, status: "active", amount: 1500, currency: "gbp", charge_date: "2026-12-02", links: { customer: "CU-1", mandate: "MD-1", subscription: "SB-1" }, email: "must-not-leak@example.test", metadata: { MemberId: "MAD-1" } }], meta: { cursors: { after: "cursor-1" } } });
  }) as typeof fetch;
  const original = { token: process.env.GOCARDLESS_CARLTON_ACCESS_TOKEN, secret: process.env.GOCARDLESS_CARLTON_WEBHOOK_SECRET, env: process.env.GOCARDLESS_CARLTON_ENVIRONMENT };
  process.env.GOCARDLESS_CARLTON_ACCESS_TOKEN = "fake-token";
  process.env.GOCARDLESS_CARLTON_WEBHOOK_SECRET = "fake-hook";
  process.env.GOCARDLESS_CARLTON_ENVIRONMENT = "sandbox";
  try {
    const snapshot = await retrieveGoCardlessAccountResources("carlton", fetcher);
    assert.deepEqual(Object.keys(snapshot.resources).sort(), names.sort());
    assert.deepEqual(snapshot.reads.customers, { httpStatus: 200, pages: 2, records: 2 });
    assert.equal(snapshot.resources.customers.length, 2);
    assert.equal(snapshot.resources.payments[0].amountMinor, 1500);
    assert.equal(snapshot.resources.customers[0].email, "must-not-leak@example.test");
    assert.equal(snapshot.resources.customers[0].legacyMemberReference, "MAD-1");
    assert.equal(snapshot.resources.customers[1].legacyMemberReference, null, "MembershipNumber and MembershipId are not ClubManager MemberId");
    assert.equal(snapshot.resources.payments[0].email, undefined);
    assert.equal(calls.filter(url => url.includes("after=cursor-1")).length, 4);
    assert.equal(calls.every(url => url.startsWith("/customers?") || url.startsWith("/mandates?") || url.startsWith("/subscriptions?") || url.startsWith("/payments?")), true);
  } finally {
    if (original.token === undefined) delete process.env.GOCARDLESS_CARLTON_ACCESS_TOKEN; else process.env.GOCARDLESS_CARLTON_ACCESS_TOKEN = original.token;
    if (original.secret === undefined) delete process.env.GOCARDLESS_CARLTON_WEBHOOK_SECRET; else process.env.GOCARDLESS_CARLTON_WEBHOOK_SECRET = original.secret;
    if (original.env === undefined) delete process.env.GOCARDLESS_CARLTON_ENVIRONMENT; else process.env.GOCARDLESS_CARLTON_ENVIRONMENT = original.env;
  }
});

test("provider customer groups correlate exact imported customer and mandate references without binding records", () => {
  const resources = {
    customers: [{ id: "CU-EXACT", status: "active", customerId: null, mandateId: null, subscriptionId: null, amountMinor: null, currency: null, chargeDate: null, displayName: "Example Member", email: "e@example.test" }],
    mandates: [{ id: "MD-EXACT", status: "active", customerId: "CU-EXACT", mandateId: null, subscriptionId: null, amountMinor: null, currency: null, chargeDate: null }],
    subscriptions: [],
    payments: [
      { id: "PM-PAID", status: "paid_out", customerId: "CU-EXACT", mandateId: "MD-EXACT", subscriptionId: null, amountMinor: 1500, currency: "GBP", chargeDate: "2026-11-01" },
      { id: "PM-PENDING", status: "confirmed", customerId: "CU-EXACT", mandateId: "MD-EXACT", subscriptionId: null, amountMinor: 1500, currency: "GBP", chargeDate: "2026-12-01" },
    ],
  };
  const imported = [{ customerId: "club-customer-1", memberLabel: "A Member", membershipName: "Standard Monthly", billingAmount: "15.00", billingInterval: "monthly", nextPaymentDate: "2026-12-01", legacyReference: "MAD10001", providerCustomerReference: "CU-EXACT", providerMandateReference: "MD-EXACT" }];
  const [group] = groupGoCardlessProviderRecords([{ account: "carlton", resources }], imported);
  assert.equal(group.sourceMatchState, "exact");
  assert.equal(group.sourceCustomerId, "club-customer-1");
  assert.deepEqual(group.sourceLegacyReferences, ["MAD10001"]);
  assert.deepEqual(group.sourceBillingIntervals, ["monthly"]);
  assert.equal(group.mandates[0].sourceMatchState, "exact");
  assert.deepEqual(group.mandates[0].sourceCustomerIds, ["club-customer-1"]);
  assert.equal(group.paymentCount, 2);
  assert.equal(group.paymentStatusCounts.paid_out, 1);
  assert.equal(group.paymentStatusCounts.confirmed, 1);
  assert.deepEqual(group.totalsByCurrency.GBP, { paidOutMinor: 1500, otherStatusMinor: 1500 });
});

test("payments without a direct customer link resolve strictly through their account's mandate and reach grouped bulk import", async () => {
  const names = ["GOCARDLESS_CARLTON_ACCESS_TOKEN", "GOCARDLESS_CARLTON_WEBHOOK_SECRET", "GOCARDLESS_CARLTON_ENVIRONMENT"];
  const original = names.map(name => process.env[name]);
  process.env.GOCARDLESS_CARLTON_ACCESS_TOKEN = "fixture-token";
  process.env.GOCARDLESS_CARLTON_WEBHOOK_SECRET = "fixture-secret";
  process.env.GOCARDLESS_CARLTON_ENVIRONMENT = "sandbox";
  const api = {
    customers: [{ id: "CU123456", status: "active", given_name: "A Member", family_name: "Example", email: "member@example.test", metadata: { MemberId: "MAD10001" } }],
    mandates: [{ id: "MD123456", status: "active", links: { customer: "CU123456" } }],
    subscriptions: [],
    payments: [
      { id: "PM123456", status: "paid_out", amount: 2999, currency: "GBP", charge_date: "2026-11-15", links: { mandate: "MD123456" } },
      { id: "PM123457", status: "confirmed", amount: 2999, currency: "GBP", charge_date: "2026-12-15", links: { mandate: "MD123456" } },
      { id: "PM123458", status: "pending_submission", amount: 2999, currency: "GBP", charge_date: "2026-12-20", links: { mandate: "MD123456" } },
      { id: "PM123459", status: "failed", amount: 2999, currency: "GBP", charge_date: "2026-10-15", links: { mandate: "MD123456" } },
    ],
  };
  try {
    const snapshot = await retrieveGoCardlessAccountResources("carlton", (async input => {
      const resource = new URL(String(input)).pathname.split("/").pop() as keyof typeof api;
      return Response.json({ [resource]: api[resource], meta: { cursors: { after: null } } });
    }) as typeof fetch);
    assert.equal(snapshot.resources.customers[0].legacyMemberReference, "MAD10001");
    assert.equal(snapshot.resources.payments.every(payment => payment.customerId === "CU123456" && payment.customerResolution === "mandate"), true);
    const source = normalizeGoCardlessImportSourceRow("club-customer-123", {
      fullName: "A Member Example", membershipName: "Standard Monthly", billingAmount: "29.99",
      billingInterval: "monthly", nextPaymentDate: "2026-12-15", legacyReference: "MAD10001",
    }, { gocardless_customer_id: "CU123456", gocardless_mandate_id: "MD123456" });
    const [group] = groupGoCardlessProviderRecords([{ account: snapshot.account, resources: snapshot.resources }], [source]);
    assert.equal(group.paymentCount, 4);
    assert.deepEqual(group.paymentStatusCounts, { paid_out: 1, confirmed: 1, pending_submission: 1, failed: 1 });
    assert.equal(group.sourceMatchState, "exact");
    const candidate = buildGoCardlessMandateOnlyCandidates([{ account: snapshot.account, resources: snapshot.resources }], [source], []);
    assert.equal(candidate.length, 1);
    const metadataSource = normalizeGoCardlessImportSourceRow("club-customer-123", {
      memberId: "MAD10001", fullName: "A Member Example", membershipName: "Standard Monthly", billingAmount: "29.99",
      billingInterval: "monthly", nextPaymentDate: "2026-12-15", legacyReference: "MAD10001", homeLocation: "Madhouse Carlton",
    });
    assert.equal(buildGoCardlessMandateOnlyCandidates([{ account: snapshot.account, resources: snapshot.resources }], [metadataSource], [])[0]?.identityEvidence, "verified_provider_metadata");
    const prepared = prepareGoCardlessFinancialImport(snapshot.account, snapshot.resources.payments, snapshot.resources.mandates);
    assert.equal(prepared.rows.length, 4);
    assert.equal(prepared.failed, 0);
    assert.equal(prepared.rows[0].provider_customer_reference, "CU123456");
    assert.equal(prepared.rows[0].provider_mandate_reference, "MD123456");
    assert.deepEqual(prepared.rows.map(row => row.provider_status), ["paid_out", "confirmed", "pending_submission", "failed"]);
  } finally {
    names.forEach((name, index) => { if (original[index] === undefined) delete process.env[name]; else process.env[name] = original[index]; });
  }
});

test("payment customer link must agree with its mandate customer and resolution cannot cross accounts", () => {
  const payment = { ...baseResource("PM12345", "confirmed"), customerId: "CU99999", mandateId: "MD12345", amountMinor: 1000, currency: "GBP" };
  const mandate = { ...baseResource("MD12345", "active"), customerId: "CU12345" };
  assert.equal(normalizeGoCardlessPaymentSnapshotResult("carlton", payment, [mandate]).failure, "customer_mandate_mismatch");
  const noSameAccountMandate = normalizeGoCardlessPaymentSnapshotResult("rotherham", { ...payment, customerId: null }, []);
  assert.equal(noSameAccountMandate.failure, "mandate_not_found");
  assert.equal(normalizeGoCardlessPaymentSnapshotResult("carlton", { ...payment, customerId: null }, [mandate]).snapshot?.customerReference, "CU12345");
});

test("raw Club Manager provider aliases are usable only when they are unambiguous", () => {
  assert.equal(normalizeGoCardlessImportSourceRow("customer-1", {}, { gocardless_customer_id: "CU123", gocardless_mandate_id: "MD123" }).providerMandateReference, "MD123");
  const conflict = normalizeGoCardlessImportSourceRow("customer-1", {}, { gocardless_customer_id: "CU123", provider_customer_reference: "CU456", gocardless_mandate_id: "MD123" });
  assert.equal(conflict.providerCustomerReference, null);
  assert.equal(conflict.providerMandateReference, "MD123");
  const mismatch = normalizeGoCardlessImportSourceRow("customer-1", { providerCustomerReference: "CU456" }, { gocardless_customer_id: "CU123", gocardless_mandate_id: "MD123" });
  assert.equal(mismatch.providerCustomerReference, null);
  assert.equal(normalizeGoCardlessImportSourceRow("customer-2", { memberId: 12345, membershipNumber: 67890, membershipRecordId: 45678 }).memberId, "12345");
  assert.equal(normalizeGoCardlessImportSourceRow("customer-2", { memberId: 12345, membershipNumber: 67890, membershipRecordId: 45678 }).membershipNumber, "67890");
  assert.equal(normalizeGoCardlessImportSourceRow("customer-2", { memberId: 12345, membershipNumber: 67890, membershipRecordId: 45678 }).membershipRecordId, "45678");
});

test("GoCardless ClubManager MemberId metadata proposes only a unique same-venue identity for manager review", () => {
  const resources = {
    customers: [{ ...baseResource("CU-META", "active"), legacyMemberReference: "MAD200", displayName: "Member Two" }],
    mandates: [{ ...baseResource("MD-META", "active"), customerId: "CU-META", amountMinor: 2500, currency: "GBP" }],
    subscriptions: [], payments: [],
  };
  const source = normalizeGoCardlessImportSourceRow("club-customer-2", {
    memberId: "MAD200", legacyReference: "MAD200", fullName: "Member Two", membershipName: "Standard Monthly",
    billingAmount: "25.00", billingInterval: "monthly", nextPaymentDate: "2026-12-15", homeLocation: "Madhouse Carlton",
  });
  const [group] = groupGoCardlessProviderRecords([{ account: "carlton", resources }], [source]);
  assert.equal(group.sourceMatchState, "metadata_review");
  assert.equal(group.sourceCustomerId, "club-customer-2");
  const [candidate] = buildGoCardlessMandateOnlyCandidates([{ account: "carlton", resources }], [source], []);
  assert.equal(candidate.identityEvidence, "verified_provider_metadata");
  assert.equal(candidate.legacyReference, "MAD200");
  assert.equal(buildGoCardlessMandateOnlyCandidates([{ account: "rotherham", resources }], [source], []).length, 0);
  assert.equal(buildGoCardlessMandateOnlyCandidates([{ account: "carlton", resources }], [source, { ...source, customerId: "another-customer" }], []).length, 0);
  assert.equal(buildGoCardlessMandateOnlyCandidates([{ account: "carlton", resources }], [{ ...source, householdReference: "HOUSE-1" }], []).length, 0);
  const conflict = { ...resources, mandates: [{ ...resources.mandates[0], legacyMemberReference: "MAD201" }] };
  assert.equal(buildGoCardlessMandateOnlyCandidates([{ account: "carlton", resources: conflict }], [source], []).length, 0);
  const membershipNumberOnly = normalizeGoCardlessImportSourceRow("club-customer-2", {
    membershipNumber: "MAD200", membershipRecordId: "MAD200", legacyReference: "MAD200", fullName: "Member Two", homeLocation: "Madhouse Carlton",
  });
  assert.equal(buildGoCardlessMandateOnlyCandidates([{ account: "carlton", resources }], [membershipNumberOnly], []).length, 0,
    "MembershipNumber/MembershipId are not interchangeable with ClubManager MemberId");
});

test("corroborated email, full name and venue produce a review-only candidate, never a bulk-safe identity", () => {
  const resources = {
    customers: [{ ...baseResource("CU-CORROBORATED", "active"), displayName: "Alex Member", email: "alex@example.test" }],
    mandates: [{ ...baseResource("MD-CORROBORATED", "active"), customerId: "CU-CORROBORATED", amountMinor: 1500, currency: "GBP", frequency: "monthly" as const }], subscriptions: [], payments: [],
  };
  const one = normalizeGoCardlessImportSourceRow("club-customer-a", {
    fullName: "Alex Member", email: "ALEX@example.test", homeLocation: "Madhouse Carlton", membershipName: "Standard Monthly", billingAmount: "15.00", billingInterval: "monthly",
  });
  const [group] = groupGoCardlessProviderRecords([{ account: "carlton", resources }], [one]);
  assert.equal(group.identityCandidates.length, 1);
  assert.equal(group.identityCandidates[0].matchBasis, "corroborated_identity");
  assert.equal(group.identityCandidates[0].bulkSafe, false);
  assert.ok(group.identityCandidates[0].evidence.includes("Imported recurring amount and interval agree with a provider mandate"));
  const collision = normalizeGoCardlessImportSourceRow("club-customer-b", {
    fullName: "Alex Member", email: "alex@example.test", homeLocation: "Madhouse Carlton",
  });
  assert.equal(groupGoCardlessProviderRecords([{ account: "carlton", resources }], [one, collision])[0].identityCandidates.length, 0);
});

test("Production-shaped profiles generate a review candidate when import homeLocation is absent", () => {
  const resources = {
    customers: [{ ...baseResource("CU-LIVE-SHAPE", "active"), displayName: "Jamie Member", email: "Jamie@example.test" }],
    mandates: [{ ...baseResource("MD-LIVE-SHAPE", "active"), customerId: "CU-LIVE-SHAPE", amountMinor: null, currency: null }],
    subscriptions: [], payments: [],
  };
  const rawRow = normalizeGoCardlessImportSourceRow("club-customer-703", {
    fullName: "Jamie Member", email: "Jamie@example.test", legacyReference: "MAD10703",
  });
  assert.equal(rawRow.homeLocation, null, "mirrors retained import rows without normalized homeLocation");
  // The action loader enriches this evidence from club_customers.email and
  // club_customers.preferred_location_id -> club_locations.name.
  const profileEnriched = { ...rawRow, memberLabel: "Jamie Member", email: "Jamie@example.test", homeLocation: "Madhouse Carlton" };
  const duplicateImportRow = { ...profileEnriched, legacyReference: "MAD10703" };
  const [group] = groupGoCardlessProviderRecords([{ account: "carlton", resources }], [profileEnriched, duplicateImportRow]);
  assert.equal(group.identityCandidates.length, 1, "repeated import rows resolve to one actual Club customer identity");
  assert.equal(group.identityCandidates[0].customerId, "club-customer-703");
  assert.equal(group.identityCandidates[0].matchBasis, "corroborated_identity");
  assert.equal(group.identityCandidates[0].bulkSafe, false);
  assert.equal(group.identityCandidates[0].bulkReviewEligible, true);
  assert.equal(group.identityReviewState, "candidate");
});

test("legacy import identity crosswalk attaches source rows to one actual Club customer without guessing", () => {
  const identities = [{ sourceMemberReference: "MAD10999", customerId: "customer-verified" }];
  assert.deepEqual(resolveGoCardlessImportCustomerIdentity(null, "MAD10999", identities), { customerId: "customer-verified", conflict: false });
  assert.deepEqual(resolveGoCardlessImportCustomerIdentity("customer-verified", "MAD10999", identities), { customerId: "customer-verified", conflict: false });
  assert.deepEqual(resolveGoCardlessImportCustomerIdentity("other-customer", "MAD10999", identities), { customerId: "other-customer", conflict: true });
  assert.deepEqual(resolveGoCardlessImportCustomerIdentity(null, "UNKNOWN", identities), { customerId: null, conflict: false });
  assert.deepEqual(resolveGoCardlessImportCustomerIdentity(null, "MAD10999", [...identities, { sourceMemberReference: "MAD10999", customerId: "second-customer" }]), { customerId: null, conflict: true });
});

test("corroborated suggestions reject shared Club emails, households and venue conflicts while allowing provider duplicates", () => {
  const provider = { ...baseResource("CU-SUGGEST", "active"), displayName: "Taylor Member", email: "taylor@example.test" };
  const resources = { customers: [provider], mandates: [], subscriptions: [], payments: [] };
  const one = normalizeGoCardlessImportSourceRow("club-one", { fullName: "Taylor Member", email: "taylor@example.test" });
  const corroborated = { ...one, memberLabel: "Taylor Member", email: "taylor@example.test", homeLocation: "Carlton" };
  const matches = (rows: GoCardlessImportSourceRow[]) => groupGoCardlessProviderRecords([{ account: "carlton", resources }], rows)[0];
  assert.equal(matches([corroborated]).identityCandidates.length, 1);
  assert.equal(matches([corroborated, { ...corroborated, customerId: "club-two", memberLabel: "Taylor Member" }]).identityCandidates.length, 0, "shared email across Club profiles is held");
  assert.equal(matches([{ ...corroborated, householdReference: "household-1" }]).identityCandidates.length, 0, "household evidence is held");
  assert.equal(matches([{ ...corroborated, evidenceConflict: true }])["identityReviewState"], "ambiguous", "contradictory retained source evidence is held");
  assert.equal(matches([{ ...corroborated, homeLocation: "Rotherham" }]).identityCandidates.length, 0, "different venue is not corroboration");
  const providerReferenceConflict = groupGoCardlessProviderRecords([{ account: "carlton", resources }], [
    { ...corroborated, providerCustomerReference: provider.id },
    { ...corroborated, customerId: "club-two", providerCustomerReference: provider.id, memberLabel: "Taylor Other" },
  ])[0];
  assert.equal(providerReferenceConflict.identityCandidates.length, 0, "exact imported provider identity conflicts are never bulk candidates");
  assert.equal(providerReferenceConflict.identityReviewState, "ambiguous");
  const duplicateProvider = { ...baseResource("CU-SUGGEST-2", "active"), displayName: "Taylor Member", email: "taylor@example.test" };
  const duplicateProviderGroup = groupGoCardlessProviderRecords([{ account: "carlton", resources: { ...resources, customers: [provider, duplicateProvider] } }], [corroborated])[0];
  assert.equal(duplicateProviderGroup.identityCandidates.length, 1, "each historical provider identity may map to the same unique Club customer");
  assert.ok(duplicateProviderGroup.identityCandidates[0].evidence.some(value => value.includes("other provider customer records")));
  assert.equal(duplicateProviderGroup.identityCandidates[0].bulkReviewEligible, true);
  assert.equal(duplicateProviderGroup.identityCandidates[0].bulkSafe, false);
  const duplicateGroups = groupGoCardlessProviderRecords([{ account: "carlton", resources: { ...resources, customers: [provider, duplicateProvider] } }], [corroborated, { ...corroborated, providerCustomerReference: duplicateProvider.id }]);
  assert.equal(duplicateGroups.length, 2);
  assert.deepEqual(duplicateGroups.map(group => group.identityCandidates[0].customerId), ["club-one", "club-one"]);
  assert.equal(duplicateGroups[0].identityCandidates[0].identityGroupKey, duplicateGroups[1].identityCandidates[0].identityGroupKey);
});

test("conflicting imported customer or legacy references remain manual review, including repeated provider mandate rows", () => {
  const resources = {
    customers: [{ id: "CU-CONFLICT", status: "active", customerId: null, mandateId: null, subscriptionId: null, amountMinor: null, currency: null, chargeDate: null }],
    mandates: [{ id: "MD-CONFLICT", status: "active", customerId: "CU-CONFLICT", mandateId: null, subscriptionId: null, amountMinor: null, currency: null, chargeDate: null }],
    subscriptions: [], payments: [],
  };
  const rows = [
    { customerId: "club-customer-1", legacyReference: "MAD10001", providerCustomerReference: "CU-CONFLICT", providerMandateReference: "MD-CONFLICT" },
    { customerId: "club-customer-2", legacyReference: "MAD10002", providerCustomerReference: "CU-CONFLICT", providerMandateReference: "MD-CONFLICT" },
  ];
  const [group] = groupGoCardlessProviderRecords([{ account: "rotherham", resources }], rows);
  assert.equal(group.sourceMatchState, "conflict");
  assert.equal(group.sourceCustomerId, null);
  assert.equal(group.mandates[0].sourceMatchState, "conflict");
});

test("read-only provider rejection is identified by account/resource without leaking credentials", async () => {
  const names = ["GOCARDLESS_CARLTON_ACCESS_TOKEN", "GOCARDLESS_CARLTON_WEBHOOK_SECRET", "GOCARDLESS_CARLTON_ENVIRONMENT"];
  const original = names.map(name => process.env[name]);
  process.env.GOCARDLESS_CARLTON_ACCESS_TOKEN = "private-test-token";
  process.env.GOCARDLESS_CARLTON_WEBHOOK_SECRET = "private-test-secret";
  process.env.GOCARDLESS_CARLTON_ENVIRONMENT = "sandbox";
  try {
    await assert.rejects(retrieveGoCardlessAccountResources("carlton", (async () => new Response("{}", { status: 401 })) as typeof fetch), error => {
      assert.ok(error instanceof GoCardlessAccountReadError);
      assert.equal(error.account, "carlton");
      assert.equal(error.failures.length, 4);
      assert.ok(error.failures.every(failure => failure.status === 401));
      assert.ok(error.failures.every(failure => failure.reason === "http"));
      assert.equal(error.message.includes("private-test"), false);
      return true;
    });
  } finally { names.forEach((name, index) => { if (original[index] === undefined) delete process.env[name]; else process.env[name] = original[index]; }); }
});

test("GoCardless 200 response with the wrong envelope is a failed read, not an empty account", async () => {
  const names = ["GOCARDLESS_CARLTON_ACCESS_TOKEN", "GOCARDLESS_CARLTON_WEBHOOK_SECRET", "GOCARDLESS_CARLTON_ENVIRONMENT"];
  const original = names.map(name => process.env[name]);
  process.env.GOCARDLESS_CARLTON_ACCESS_TOKEN = "fake-token";
  process.env.GOCARDLESS_CARLTON_WEBHOOK_SECRET = "fake-hook";
  process.env.GOCARDLESS_CARLTON_ENVIRONMENT = "sandbox";
  try {
    await assert.rejects(retrieveGoCardlessAccountResources("carlton", (async () => Response.json({ data: [] })) as typeof fetch), error => {
      assert.ok(error instanceof GoCardlessAccountReadError);
      assert.ok(error.failures.every(failure => failure.reason === "invalid_response"));
      return true;
    });
  } finally { names.forEach((name, index) => { if (original[index] === undefined) delete process.env[name]; else process.env[name] = original[index]; }); }
});

test("exact provider-reference matching never auto-accepts duplicate or cross-account matches", () => {
  const one = { account: "carlton" as const, resources: {
    customers: [{ id: "CU-1", status: "active", customerId: null, mandateId: null, subscriptionId: null, amountMinor: null, currency: null, chargeDate: null }],
    mandates: [{ id: "MD-1", status: "active", customerId: "CU-1", mandateId: null, subscriptionId: null, amountMinor: null, currency: null, chargeDate: null }],
    subscriptions: [{ id: "SB-1", status: "active", customerId: "CU-1", mandateId: "MD-1", subscriptionId: null, amountMinor: null, currency: null, chargeDate: null }], payments: [{ id: "PM-1", status: "paid_out", customerId: "CU-1", mandateId: "MD-1", subscriptionId: null, amountMinor: 1499, currency: "GBP", chargeDate: "2026-12-01" }],
  } };
  const result = classifyGoCardlessMatches([one], [sampleLocal]);
  assert.equal(result.find(row => row.providerId === "MD-1")?.classification, "matched");
  assert.equal(result.find(row => row.providerId === "PM-1")?.classification, "matched");
  const otherAccount = { ...one, account: "rotherham" as const };
  assert.equal(classifyGoCardlessMatches([one, otherAccount], [sampleLocal]).find(row => row.providerId === "MD-1")?.classification, "ambiguous");
  assert.equal(classifyGoCardlessMatches([one], [sampleLocal, { ...sampleLocal, arrangementId: "arr-2" }]).find(row => row.providerId === "MD-1")?.classification, "ambiguous");
  assert.equal(classifyGoCardlessMatches([one], []).find(row => row.providerId === "MD-1")?.classification, "unmatched");
  assert.equal(classifyGoCardlessMatches([one], [{ ...sampleLocal, accountKey: null }]).find(row => row.providerId === "MD-1")?.classification, "needs_account_link");
  assert.equal(classifyGoCardlessMatches([one, otherAccount], [{ ...sampleLocal, accountKey: null }]).find(row => row.providerId === "MD-1")?.classification, "ambiguous");
  assert.equal(classifyGoCardlessMatches([one], [sampleLocal]).find(row => row.resourceType === "subscription")?.classification, "matched");
  const detachedSubscription = { ...one, resources: { ...one.resources, subscriptions: [{ ...one.resources.subscriptions[0], customerId: "CU-other" }] } };
  assert.equal(classifyGoCardlessMatches([detachedSubscription], [sampleLocal]).find(row => row.resourceType === "subscription")?.classification, "unmatched");
  assert.equal(classifyGoCardlessMatches([one], [sampleLocal, { ...sampleLocal, arrangementId: "arr-2" }]).find(row => row.resourceType === "subscription")?.classification, "ambiguous");
});

test("historical payment can only be reviewed against one exact account-scoped customer, mandate and subscription", () => {
  const snapshot = { account: "carlton" as const, resources: {
    customers: [{ id: "CU-1", status: "active", customerId: null, mandateId: null, subscriptionId: null, amountMinor: null, currency: null, chargeDate: null }],
    mandates: [{ id: "MD-1", status: "active", customerId: "CU-1", mandateId: null, subscriptionId: null, amountMinor: null, currency: null, chargeDate: null }],
    subscriptions: [{ id: "SB-1", status: "active", customerId: "CU-1", mandateId: "MD-1", subscriptionId: null, amountMinor: 1499, currency: "GBP", chargeDate: null }],
    payments: [{ id: "PM-NEW", status: "paid_out", customerId: "CU-1", mandateId: "MD-1", subscriptionId: "SB-1", amountMinor: 1499, currency: "GBP", chargeDate: "2026-12-01" }],
  } };
  const local = [{ ...sampleLocal, providerPaymentReferences: [], providerPlanReference: "SB-1" }];
  const payment = classifyGoCardlessMatches([snapshot], local).find(row => row.providerId === "PM-NEW");
  assert.equal(payment?.classification, "import_review");
  assert.deepEqual(payment?.localArrangementIds, ["arr-1"]);
  assert.equal(classifyGoCardlessMatches([snapshot], [local[0], { ...local[0], arrangementId: "arr-2" }]).find(row => row.providerId === "PM-NEW")?.classification, "ambiguous");
  const otherAccount = { ...snapshot, account: "rotherham" as const };
  assert.equal(classifyGoCardlessMatches([snapshot, otherAccount], local).find(row => row.providerId === "PM-NEW")?.classification, "ambiguous");
});

test("GoCardless webhook signature selects exactly one account and rejects shared or invalid secrets", () => {
  const body = JSON.stringify({ events: [{ id: "EVTEST8XP9DCPK", created_at: "2026-12-01T16:00:00.000Z", action: "confirmed", resource_type: "payments", links: { payment: "PMTEST123", customer: "CUTEST123", mandate: "MDTEST123", organisation: "ORTEST123" }, details: {} }] });
  const digest = (secret: string) => createHmac("sha256", secret).update(body, "utf8").digest("hex");
  const env = { NODE_ENV: "test", GOCARDLESS_CARLTON_WEBHOOK_SECRET: "carlton-secret", GOCARDLESS_ROTHERHAM_WEBHOOK_SECRET: "rotherham-secret" } as NodeJS.ProcessEnv;
  assert.equal(identifyGoCardlessWebhookAccount(body, digest("carlton-secret"), env), "carlton");
  assert.equal(identifyGoCardlessWebhookAccount(body, digest("rotherham-secret"), env), "rotherham");
  assert.equal(identifyGoCardlessWebhookAccount(body, digest("wrong"), env), null);
  assert.equal(identifyGoCardlessWebhookAccount(body, digest("carlton-secret"), { NODE_ENV: "test", GOCARDLESS_CARLTON_WEBHOOK_SECRET: "same", GOCARDLESS_ROTHERHAM_WEBHOOK_SECRET: "same" } as NodeJS.ProcessEnv), null);
});

test("only synthetic dashboard payment references are ignored; genuine GoCardless payment IDs continue through reconciliation", () => {
  const base = { id: "EV1", created_at: "2026-12-02T11:00:00.000Z", resource_type: "payments", action: "confirmed" };
  assert.equal(isSyntheticGoCardlessPaymentEvent({ ...base, links: { payment: "index_ID_123" } }), true);
  assert.equal(isSyntheticGoCardlessPaymentEvent({ ...base, links: { payment: "PM0001ABC" } }), false);
  assert.equal(isSyntheticGoCardlessPaymentEvent({ ...base, resource_type: "mandates", links: { payment: "index_ID_123" } }), false);
});

test("mandate-only contract is proposed only from exact, single-member Club Manager terms and provider references", () => {
  const resources = {
    customers: [{ ...baseResource("CU100", "active"), displayName: "Member A" }],
    mandates: [{ ...baseResource("MD100", "active"), customerId: "CU100" }],
    subscriptions: [], payments: [],
  };
  const source: GoCardlessImportSourceRow = {
    customerId: "club-customer-1", legacyReference: "MAD100", memberLabel: "Member A", membershipName: "Standard Monthly",
    billingAmount: "29.99", billingInterval: "monthly", nextPaymentDate: "2026-12-15",
    providerCustomerReference: "CU100", providerMandateReference: "MD100", householdReference: null, payerReference: null,
  };
  const snapshots = [{ account: "carlton" as const, resources }];
  const candidate = buildGoCardlessMandateOnlyCandidates(snapshots, [source], []);
  assert.equal(candidate.length, 1);
  assert.deepEqual(candidate[0], {
    account: "carlton", customerReference: "CU100", mandateReference: "MD100", importedCustomerId: "club-customer-1",
    legacyReference: "MAD100", memberLabel: "Member A", membershipName: "Standard Monthly", amountMinor: 2999,
    currency: "GBP", frequency: "monthly", nextDueAt: "2026-12-15T12:00:00.000Z", identityEvidence: "provider_references",
  });
  assert.equal(buildGoCardlessMandateOnlyCandidates(snapshots, [source, { ...source, legacyReference: "MAD101" }], []).length, 0);
  assert.equal(buildGoCardlessMandateOnlyCandidates(snapshots, [{ ...source, householdReference: "FAM1" }], []).length, 0);
  assert.equal(buildGoCardlessMandateOnlyCandidates(snapshots, [source], [{ ...sampleLocal, accountKey: "carlton", providerCustomerReference: "CU100", providerMandateReference: "MD100" }]).length, 0);
  assert.equal(buildGoCardlessMandateOnlyCandidates(snapshots, [source], []).length, 1);
  assert.equal(buildGoCardlessMandateOnlyCandidates([
    ...snapshots, { account: "rotherham" as const, resources: { customers: [], mandates: [], subscriptions: [], payments: [] } },
  ], [source], []).length, 1);
  assert.equal(buildGoCardlessMandateOnlyCandidates([
    ...snapshots, { account: "rotherham" as const, resources: { ...resources, customers: [], mandates: [resources.mandates[0]] } },
  ], [source], []).length, 0);
});

test("provider transaction snapshots retain distinct financial statuses without creating duplicate identities", () => {
  const statuses = ["paid_out", "confirmed", "pending_submission", "failed", "cancelled", "refunded", "charged_back"];
  const mandate = { ...baseResource("MD200", "active"), customerId: "CU200" };
  const rows = statuses.map((status, index) => normalizeGoCardlessPaymentSnapshot("rotherham", {
    ...baseResource(`PM${index}`, status), customerId: "CU200", mandateId: "MD200", amountMinor: 1234, currency: "GBP",
  }, [mandate]));
  assert.deepEqual(rows.map(row => row?.status), statuses);
  assert.equal(normalizeGoCardlessPaymentSnapshot("carlton", {
    ...baseResource("index_ID_123", "confirmed"), customerId: "CU200", amountMinor: 1234, currency: "GBP",
  }), null);
  assert.equal(normalizeGoCardlessPaymentSnapshot("carlton", {
    ...baseResource("PM123", "confirmed"), customerId: "CU200", amountMinor: null, currency: "GBP",
  }), null);
});

test("GoCardless coverage requires one exact paid-out customer mandate subscription and scheduled charge date", () => {
  const payment = { ...baseResource("PM-1", "paid_out"), customerId: "CU-1", mandateId: "MD-1", subscriptionId: "SB-1",
    amountMinor: 2700, currency: "GBP", chargeDate: "2026-12-02" };
  const mandate = { ...baseResource("MD-1", "active"), customerId: "CU-1" };
  const subscription = { ...baseResource("SB-1", "active"), customerId: "CU-1", mandateId: "MD-1",
    amountMinor: 2700, currency: "GBP", frequency: "monthly" as const };
  const prepared = prepareGoCardlessFinancialImport("rotherham", [payment], [mandate], [subscription]);
  assert.equal(prepared.rows[0].membership_coverage_evidence?.subscription_reference, "SB-1");
  assert.equal(prepared.rows[0].membership_coverage_evidence?.coverage_end_at, "2027-01-02T12:00:00.000Z");
  assert.equal(prepareGoCardlessFinancialImport("rotherham", [{ ...payment, status: "confirmed" }], [mandate], [subscription]).rows[0].membership_coverage_evidence, undefined);
  assert.equal(prepareGoCardlessFinancialImport("rotherham", [payment], [mandate], [{ ...subscription, amountMinor: 3000 }]).rows[0].membership_coverage_evidence, undefined);
});
