import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { parseMinorUnits } from "../lib/club-money";
import { normalizeBarcode } from "../lib/club-barcode";
import { filterStaffCheckoutProducts } from "../components/club-staff-checkout";
import { mapCommerceProduct } from "../lib/supabase-club-repository";
import { sortCommerceProductsForOperations } from "../lib/club-commerce";

const component = readFileSync(new URL("../components/club-catalogue.tsx", import.meta.url), "utf8");
const action = readFileSync(new URL("../app/club/shop/actions.ts", import.meta.url), "utf8");

test("catalogue management uses the authoritative pricing capability and exact GBP minor units", () => {
  assert.match(action, /saveCommerceProduct/);
  assert.match(action, /hasCapability\(value\.organisation\.id, value\.userId, "commerce\.pricing_manage"\)/);
  assert.equal(parseMinorUnits("22.00"), 2200);
  assert.equal(parseMinorUnits("15"), 1500);
  assert.equal(parseMinorUnits("10.001"), undefined);
  assert.match(component, /Barcode/);
  assert.match(component, /Physical stock tracked/);
  assert.match(component, /mediaUrl/);
  assert.match(component, /Finance reporting category/);
  assert.match(action, /club_set_product_reporting_category_secure/);
});

test("historical reporting category corrections are explicit, product scoped, and audited", () => {
  const migration = readFileSync(new URL("../supabase/migrations/2027-03-10-commerce-reporting-category-history-and-stripe-recovery.sql", import.meta.url), "utf8");
  const component = readFileSync(new URL("../components/club-product-reporting-categories.tsx", import.meta.url), "utf8");
  assert.match(component, /Correct existing order lines for this exact product/);
  assert.match(action, /p_apply_to_existing_order_lines:input\.applyToExistingOrderLines===true/);
  assert.match(migration, /commerce\.reporting_category_corrected/);
  assert.match(migration, /product_id=p_product_id and organisation_id=p_organisation_id/);
  assert.match(migration, /historical_lines_updated/);
  assert.match(migration, /p_order_id is null or order_id=p_order_id/);
});

test("historical ABE correction uses only the two verified product IDs and exact order identity", () => {
  const migration = readFileSync(new URL("../supabase/migrations/2027-03-11-abe-sachet-reporting-category-correction.sql", import.meta.url), "utf8");
  assert.match(migration, /18ec8bca-72e5-4c38-a98f-8e57ba21d49a/);
  assert.match(migration, /5b3ee679-ac0b-4e99-924e-94429ffe7cec/);
  assert.match(migration, /8f827abd-7f7f-4a70-a5e9-c0916f05a971/);
  assert.match(migration, /reporting_category='supplements'/);
  assert.doesNotMatch(migration, /stripe_merchant_entity/);
});

test("catalogue preparation never creates stock movements", () => {
  assert.doesNotMatch(action.slice(action.indexOf("saveCatalogueProductAction")), /adjustInventory/);
  assert.match(component, /No local products have been added yet/);
});

test("barcode identity preserves leading zeroes and lookup remains candidate-only", () => {
  assert.equal(normalizeBarcode(" 00505655207376 "), "00505655207376");
  assert.equal(normalizeBarcode("not-a-barcode"), undefined);
  assert.match(action, /OpenFoodFactsBarcodeProvider/);
  assert.match(action, /Couldn’t identify this product online/);
  assert.doesNotMatch(action.slice(action.indexOf("lookupBarcodeAction")), /saveCommerceProduct/);
  assert.match(component, /Look up product/);
});

test("Madhouse preparation keeps Collagen out of a false ten-pound unit price", () => {
  const csv = readFileSync(new URL("../docs/madhouse-catalogue-demo.csv", import.meta.url), "utf8");
  assert.doesNotMatch(csv, /^#/m);
  assert.match(csv, /Creatine Gummies,Creatine,15\.00,5056555207376/);
  assert.match(csv, /Collagen,Health & Wellness,,/);
  assert.doesNotMatch(csv, /Collagen[^\n]*10\.00/);
});

test("staff checkout filters the catalogue by name, brand, SKU, barcode and category", () => {
  const products = [{ id: "1", organisationId: "o", name: "Creatine Gummies", brand: "Applied Nutrition", sku: "CG-1", barcode: "00505655207376", category: "Supplements", active: true, stockTracked: true, sellPriceMinor: 1500, currency: "GBP", createdAt: "", updatedAt: "" }];
  assert.equal(filterStaffCheckoutProducts(products, "applied").length, 1);
  assert.equal(filterStaffCheckoutProducts(products, "005056").length, 1);
  assert.equal(filterStaffCheckoutProducts(products, "supplements").length, 1);
  assert.equal(filterStaffCheckoutProducts(products, "unknown").length, 0);
});

test("commerce product mapping preserves optional brand and media", () => {
  const product = mapCommerceProduct({ id: "p", organisation_id: "o", name: "Creatine Gummies", brand: "Applied Nutrition", active: true, stock_tracked: true, sell_price_minor: 1500, currency: "GBP", media: { url: "/products/creatine.png" }, created_at: "", updated_at: "" });
  assert.equal(product.brand, "Applied Nutrition");
  assert.deepEqual(product.media, { url: "/products/creatine.png" });
});


test("operational product lists keep physical club products before supplier-only products", () => {
  const supplier = { id: "supplier", organisationId: "o", name: "Supplier", active: true, stockTracked: false, sellPriceMinor: 1000, currency: "GBP", createdAt: "", updatedAt: "" };
  const local = { ...supplier, id: "local", name: "Local", stockTracked: true };
  assert.deepEqual(sortCommerceProductsForOperations([supplier, local]).map(product => product.id), ["local", "supplier"]);
});
