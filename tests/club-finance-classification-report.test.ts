import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const page = readFileSync("app/club/payments/page.tsx", "utf8");

test("unclassified commerce stays visible but is excluded from classified Products and Services net sales", () => {
  assert.match(page, /categoryNetSales\(categoryRows[^\n]+\["uncategorized","membership"\]/);
  assert.match(page, /Uncategorised sales remain visible here and are excluded from classified Products &amp; Services net sales/);
  assert.match(page, /Merchant routing does not set revenue category/);
});
