import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { calculateStockValuation } from "../lib/club-stock-valuation";

const product = (overrides: Record<string, unknown> = {}) => ({
  id: "variant-a", name: "Shirt · Small", stockTracked: true, currency: "GBP",
  sellPriceMinor: 1200, costPriceMinor: 500, costExVatVerified: true, taxCode: "vat:20", ...overrides,
});

test("values physical variant quantities in a consistent ex-VAT basis", () => {
  const result = calculateStockValuation([product()], [{ productId: "variant-a", onHand: 2 }]);
  assert.equal(result.costValueMinor, 1000);
  assert.equal(result.retailValueExVatMinor, 2000);
  assert.equal(result.potentialGrossProfitMinor, 1000);
  assert.equal(result.potentialGrossMarginPercent, 50);
});

test("missing cost and VAT never become zero-valued profit inputs", () => {
  const result = calculateStockValuation([product({ costPriceMinor: undefined, taxCode: undefined })], [{ productId: "variant-a", onHand: 1 }]);
  assert.equal(result.costValueMinor, 0);
  assert.equal(result.retailValueExVatMinor, 0);
  assert.equal(result.missingCostProducts, 1);
  assert.equal(result.unknownVatProducts, 1);
  assert.equal(result.potentialGrossProfitMinor, undefined);
  assert.equal(result.potentialGrossMarginPercent, undefined);
});

test("non-stock-tracked supplier-held products and unmatched records are excluded and flagged", () => {
  const result = calculateStockValuation([product({ stockTracked: false })], [{ productId: "variant-a", onHand: 4 }, { productId: "missing", onHand: 2 }]);
  assert.equal(result.costValueMinor, 0);
  assert.equal(result.retailValueExVatMinor, 0);
  assert.equal(result.incompleteStockRecords, 2);
  assert.equal(result.potentialGrossProfitMinor, undefined);
});

test("negative ledger balance is surfaced rather than valued", () => {
  const result = calculateStockValuation([product()], [{ productId: "variant-a", onHand: -1 }]);
  assert.equal(result.negativeStockProducts, 1);
  assert.equal(result.costValueMinor, 0);
  assert.equal(result.potentialGrossProfitMinor, undefined);
});

test("Finance access gate runs before valuation reads and its venue filter scopes stock movements", () => {
  const page = readFileSync(resolve(process.cwd(), "app/club/payments/page.tsx"), "utf8");
  const rls = readFileSync(resolve(process.cwd(), "supabase/migrations/2026-09-08-club-commerce-payments-inventory.sql"), "utf8");
  assert.ok(page.indexOf('hasCapability(context.organisation.id, user.id, "finance.view")') < page.indexOf("await loadPhysicalStockValuation(client"));
  assert.match(page, /if \(locationId\) query = query\.eq\("location_id", locationId\)/);
  assert.match(page, /eq\("organisation_id", organisationId\)/);
  assert.match(rls, /create policy club_stock_movements_staff_select on public\.club_stock_movements for select to authenticated using \(public\.club_has_active_role\(organisation_id,array\['gym_staff','gym_admin','owner'\]\)\)/);
});

