import assert from "node:assert/strict";
import test from "node:test";
import { financeDateRangeIsSupported, parseFinanceLocationFilter } from "../lib/club-finance-filters";

test("Finance treats empty location as unscoped and rejects malformed UUIDs instead of broadening scope", () => {
  assert.deepEqual(parseFinanceLocationFilter(undefined), { locationId: null, valid: true });
  assert.deepEqual(parseFinanceLocationFilter(""), { locationId: null, valid: true });
  assert.deepEqual(parseFinanceLocationFilter("  "), { locationId: null, valid: true });
  assert.deepEqual(parseFinanceLocationFilter("not-a-uuid"), { locationId: null, valid: false });
  assert.deepEqual(parseFinanceLocationFilter("fa44592a-1593-4ad3-a621-63a4a4bcbceb"), { locationId: "fa44592a-1593-4ad3-a621-63a4a4bcbceb", valid: true });
});

test("Finance rejects ranges its reporting RPCs cannot serve before issuing failing queries", () => {
  const from = new Date("2026-01-01T00:00:00.000Z");
  assert.equal(financeDateRangeIsSupported(from, new Date("2027-01-02T00:00:00.000Z")), true);
  assert.equal(financeDateRangeIsSupported(from, new Date("2027-01-04T00:00:00.000Z")), false);
  assert.equal(financeDateRangeIsSupported(new Date("2027-01-02T00:00:00.000Z"), from), false);
});
