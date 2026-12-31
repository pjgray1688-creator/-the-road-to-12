import assert from "node:assert/strict";
import test from "node:test";
import { canonicalMadhouseProfileAccess } from "../lib/club-member-profile-access";
import { MADHOUSE_PRODUCTION_ORGANISATION_ID } from "../lib/madhouse-catalogue";

test("unlinked Madhouse profile uses canonical access and contract validity", () => {
  assert.deepEqual(canonicalMadhouseProfileAccess(MADHOUSE_PRODUCTION_ORGANISATION_ID, {
    access_allowed: true, membership_id: "membership-1", valid_until: "2027-01-04T00:00:00Z",
  }), {
    accessAllowed: true, state: "active", membershipId: "membership-1", validUntil: "2027-01-04T00:00:00Z",
  });
});

test("canonical pending or expired access is not inferred from imported dates", () => {
  assert.deepEqual(canonicalMadhouseProfileAccess(MADHOUSE_PRODUCTION_ORGANISATION_ID, {
    access_allowed: false, state: "needs_attention", reason: "Grace expired",
  }), { accessAllowed: false, state: "needs_attention", reason: "Grace expired" });
  assert.equal(canonicalMadhouseProfileAccess(MADHOUSE_PRODUCTION_ORGANISATION_ID, undefined)?.state, "unavailable");
});

test("other organisations retain their existing access calculation", () => {
  assert.equal(canonicalMadhouseProfileAccess("other-org", { access_allowed: false }), undefined);
});
