import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ACTIVE_SPORTS_HEADERS, prepareActiveSportsImport, supplierPricing, parseActiveSportsCommercialFields, durableSupplierRowsToProducts, supplierCatalogueOffersToDurableRows, supplierRowsToDurableRows, buildClubShopProductUniverse, activeSportsCoverage, supplierVariantOrderable, activeSportsIdentity, type DurableSupplierParentRow } from "../lib/club-supplier-catalogue";
import { resolveMemberProductAvailability, supplierOrderable } from "../lib/club-member-availability";
import { paginateCards } from "../lib/club-pagination";
import { groupProductFamilies, memberVariantChoices } from "../lib/club-product-families";

const headers = [...ACTIVE_SPORTS_HEADERS, "Trade Cost ex VAT", "VAT Rate", "Cost Source / Snapshot"];
const record: Record<string, string> = { Supplier: "Active Sports", Brand: "Per4m Nutrition", "Parent Product": "Whey", Category: "Supplements", "Size / Format": "2kg", "Variant / Flavour": "Chocolate", "Pack Qty": "1", "Member Order Unit": "Tub", "Supplier Stock": "In stock", "Stock Checked": "2026-09-10", "Trade Cost ex VAT": "20.00", "VAT Rate": "20%", "Cost Source / Snapshot": "Reviewed final supplier snapshot" };
function csv(...rows: Array<Record<string, string>>) { const escape = (value: string) => `"${value.replaceAll('"','""')}"`; return [headers.map(escape).join(","), ...rows.map(row => headers.map(key => escape(row[key] ?? "")).join(","))].join("\n"); }

test("shop pagination pages family cards in groups of 48", () => {
  const cards = Array.from({ length: 100 }, (_, index) => index);
  assert.deepEqual(paginateCards(cards, 1).items, cards.slice(0, 48));
  assert.deepEqual(paginateCards(cards, 2).items, cards.slice(48, 96));
  assert.deepEqual(paginateCards(cards, 3).items, cards.slice(96));
  assert.equal(paginateCards(cards, 3).totalPages, 3);
  assert.equal(paginateCards(cards.slice(0, 48), 1).totalPages, 1);
});

test("shop totals and pagination use only renderable parent cards", async () => {
  const { filterRenderableFamilyCards, groupProductFamilies } = await import("../lib/club-product-families");
  const { paginateCards } = await import("../lib/club-pagination");
  const base = { organisationId: "org", active: true, stockTracked: false, currency: "GBP", createdAt: "", updatedAt: "" } as any;
  const products = [
    { ...base, id: "available-a", familyId: "family-a", name: "Whey", sellPriceMinor: 1000 },
    { ...base, id: "available-b", familyId: "family-a", name: "Whey", sellPriceMinor: 1100, variantOptions: { size: "2kg" } },
    { ...base, id: "unavailable", familyId: "family-b", name: "Hidden", sellPriceMinor: 1200 },
    { ...base, id: "no-price", familyId: "family-c", name: "Unpriced", sellPriceMinor: 0 },
    { ...base, id: "archived-parent-product", familyId: "family-d", name: "Archived parent", sellPriceMinor: 1300 },
  ];
  const families = [
    ...["family-a", "family-b", "family-c", "family-d"].map((id, index) => ({ id, organisationId: "org", name: id, active: id !== "family-d", archivedAt: id === "family-d" ? "2026-10-01" : undefined, sortPosition: index })),
  ];
  const availability = { "available-a": "IN_GYM", "available-b": "UNAVAILABLE", unavailable: "UNAVAILABLE", "no-price": "IN_GYM" };
  const cards = filterRenderableFamilyCards(groupProductFamilies(products, families, "org", availability), availability);
  assert.equal(cards.length, 1);
  assert.deepEqual(cards[0].variants.map(item => item.id), ["available-a"]);
  const page = paginateCards(cards, 1, 1);
  assert.equal(page.total, cards.length);
  assert.equal(page.totalPages, 1);
  assert.equal(page.start, 1);
  assert.equal(page.end, 1);
});

test("Rotherham Active Sports stocktake reconciles exact quantities by ledger delta", () => {
  const sql = readFileSync("supabase/migrations/2026-09-15-active-sports-rotherham-stocktake.sql", "utf8");
  for (const name of ["Creatine Gummies", "Cream of Rice", "Vitamin D3 + K2", "Shilajit", "Lions Mane", "Ashwa+", "Glutamine", "Loaded H2O", "Creatine Monohydrate Powder", "Loaded EAA", "100% Whey Protein Professional", "Performance Protein", "Instant Mass Heavyweight"]) assert.match(sql, new RegExp(name.replace(/[+%]/g, "\\$&")));
  assert.match(sql, /Rotherham physical stocktake 2026-09-13/);
  assert.match(sql, /stocktake_adjustment/);
  assert.match(sql, /v_row\.qty-v_row\.current_qty/);
  assert.match(sql, /lower\(btrim\(name\)\)='rotherham'/);
  assert.doesNotMatch(sql, /carlton/);
  assert.match(sql, /Scitec Nutrition/);
  assert.match(sql, /v_row record/);
  assert.match(sql, /from resolved resolved_row/);
  assert.match(sql, /stock_rows as/);
  assert.doesNotMatch(sql, /\bfor r in\b|\bfrom resolved r\b|sm\.product_id=r\.product_id/);
  assert.doesNotMatch(sql, /set name='100% Whey Protein Professional'/);
  assert.match(sql, /set parent_product_id=v_professional_id/);
  assert.match(sql, /parent_product_id=v_isolate_id/);
  assert.match(sql, /match count %/);
  assert.match(sql, /not exists \(\s*select 1\s+from public\.club_stock_movements existing_move/s);
  assert.doesNotMatch(sql, /on conflict\s*\(\s*organisation_id\s*,\s*idempotency_key\s*\)/i);
  assert.match(sql, /100% Whey Protein Professional/);
  assert.match(sql, /Loaded H2O/);
  assert.match(sql, /Blue Bears/);
  assert.match(sql, /Conteh Sports/);
  assert.match(sql, /Salted Caramel/);
});

test("missing-seven stocktake is narrowly scoped and normalizes exact identities", () => {
  const sql = readFileSync("supabase/migrations/2026-09-16-active-sports-rotherham-stocktake-missing-seven.sql", "utf8");
  for (const name of ["Conteh Sports", "DNA Sports", "Lions Mane", "Zinc, Magnesium and Vitamin B6", "Ashwa+", "Glutamine", "100% Whey Protein Professional"]) assert.match(sql, new RegExp(name.replace(/[+%]/g, "\\$&")));
  assert.match(sql, /regexp_replace\(lower\(coalesce\(pp\.brand,''\)\)/);
  assert.match(sql, /'default','noflavour','unflavoured','unflavored','none'/);
  assert.match(sql, /set parent_product_id=professional_parent\.id/);
  assert.match(sql, /100% whey isolate/);
  assert.match(sql, /strawberrywhitechocolate/);
  assert.match(sql, /target_qty-v_row\.current_qty/);
  assert.match(sql, /organisation_id=v_org and (?:sm\.)?location_id=v_location/);
  assert.doesNotMatch(sql, /on conflict\s*\(/i);
  assert.doesNotMatch(sql, /Carlton|carlton/);
  assert.doesNotMatch(sql, /Apex|Vorplex|Warrior|Monster|fridge/i);
});

test("20% and VAT FREE costs feed 30% gross margin and upward whole-pound floor", () => {
  assert.deepEqual(supplierPricing(2000, 0), { trueCostMinor: 2000, recommendedFloorMinor: 2900, livePriceMinor: 2900, marginPercent: 900 / 2900 * 100, belowFloor: false });
  assert.equal(supplierPricing(2000, .2).trueCostMinor, 2400);
  assert.equal(supplierPricing(2000, .2).recommendedFloorMinor, 3500);
  assert.equal(supplierPricing(2030, 0).recommendedFloorMinor, 2900); // exactly £29, not £30
  assert.equal(supplierPricing(0, 0).recommendedFloorMinor, 0);
  for (const rate of ["0", "0%", "VAT FREE"]) assert.equal(prepareActiveSportsImport(csv({ ...record, "VAT Rate": rate })).rows[0].purchaseVatRate, 0);
  assert.equal(prepareActiveSportsImport(csv({ ...record, "VAT Rate": "0.2" })).rows[0].purchaseVatRate, .2);
  assert.equal(prepareActiveSportsImport(csv({ ...record, "VAT Rate": "" })).rows[0].purchaseVatRate, .2);
});

test("manual live price survives new cost, recalculating the floor and flag instead of overwriting", () => {
  const approved = supplierPricing(1000, .2, 2000);
  const refreshed = supplierPricing(2000, .2, approved.livePriceMinor);
  assert.equal(refreshed.livePriceMinor, 2000);
  assert.equal(refreshed.recommendedFloorMinor, 3500);
  assert.equal(refreshed.belowFloor, true);
});

test("whole unavailable parent excluded, genuine unavailable sibling retained", () => {
  const parsed = prepareActiveSportsImport(csv(record, { ...record, "Variant / Flavour": "Vanilla", "Supplier Stock": "Out of stock" }, { ...record, "Parent Product": "Other whey", "Supplier Stock": "Out of stock" }));
  assert.equal(parsed.errors.length, 0);
  assert.equal(parsed.summary.retainedParentProducts, 1);
  assert.equal(parsed.summary.exactVariants, 2);
  assert.equal(parsed.summary.unavailableSiblingsRetained, 1);
  assert.equal(parsed.summary.excludedParents, 1);
});

test("variant identity includes flavour and size while barcode/SKU remain linking metadata", () => {
  const a = { supplier: "Active Sports", name: "Whey", flavour: "Chocolate", size: "2kg", supplierSku: "000123", stockStatus: "available" as const };
  assert.equal(activeSportsIdentity(a), activeSportsIdentity({ ...a, name: "Updated whey" }));
  const parsed = prepareActiveSportsImport(csv({ ...record, "Supplier SKU": "000123" }, { ...record, "Supplier SKU": "000123", "Variant / Flavour": "Vanilla" }));
  assert.deepEqual(parsed.duplicateRows, []);
  assert.equal(parsed.duplicateGroups.length, 0);
  const sameVariant = prepareActiveSportsImport(csv({ ...record, "Supplier SKU": "000123" }, { ...record, "Supplier SKU": "000123", "Barcode": "00999999" }));
  assert.deepEqual(sameVariant.duplicateRows, [2, 3]);
  const differentSize = prepareActiveSportsImport(csv({ ...record, "Supplier SKU": "000123" }, { ...record, "Supplier SKU": "000123", "Size / Format": "1kg" }));
  assert.deepEqual(differentSize.duplicateRows, []);
  const barcodeFlavours = prepareActiveSportsImport(csv({ ...record, Barcode: "12345678", "Supplier SKU": "A" }, { ...record, Barcode: "12345678", "Supplier SKU": "B", "Variant / Flavour": "Vanilla" }));
  assert.deepEqual(barcodeFlavours.duplicateRows, []);
  const differentBrand = prepareActiveSportsImport(csv({ ...record, "Supplier SKU": "BRAND-1", Brand: "10X Athletic" }, { ...record, "Supplier SKU": "BRAND-1", Brand: "Mountain Joe's" }));
  assert.deepEqual(differentBrand.duplicateRows, []);
  const sameBrand = prepareActiveSportsImport(csv({ ...record, "Supplier SKU": "BRAND-2", Brand: "10X Athletic" }, { ...record, "Supplier SKU": "BRAND-2", Brand: "10X Athletic", "Trade Cost ex VAT": "21.00" }));
  assert.deepEqual(sameBrand.duplicateRows, [2, 3]);
});

test("identical duplicates are grouped, first row is kept, and validation remains importable", () => {
  const parsed = prepareActiveSportsImport(csv(record, { ...record }));
  assert.equal(parsed.errors.length, 0);
  assert.deepEqual(parsed.duplicateRows, []);
  assert.equal(parsed.duplicateGroups.length, 1);
  assert.equal(parsed.duplicateGroups[0].identical, true);
  assert.deepEqual(parsed.duplicateGroups[0].autoIgnoredRows, [3]);
  assert.equal(parsed.summary.autoIgnoredDuplicates, 1);
  assert.equal(parsed.rows.length, 1);
});

test("duplicate identity groups expose row facts and only conflicting commercial data fails", () => {
  const sameBarcodeDifferentSku = prepareActiveSportsImport(csv({ ...record, Barcode: "12345678", "Supplier SKU": "SKU-A" }, { ...record, Barcode: "12345678", "Supplier SKU": "SKU-B" }));
  assert.equal(sameBarcodeDifferentSku.duplicateGroups.length, 0);
  const sameFlavour = prepareActiveSportsImport(csv({ ...record, Barcode: "12345678", "Supplier SKU": "SKU-A" }, { ...record, Barcode: "12345678", "Supplier SKU": "SKU-A", "Trade Cost ex VAT": "21.00" }));
  assert.equal(sameFlavour.duplicateGroups.length, 1);
  assert.equal(sameFlavour.duplicateGroups[0].identical, false);
  assert.deepEqual(sameFlavour.duplicateGroups[0].conflictingRows, [2, 3]);
  assert.match(sameFlavour.duplicateGroups[0].identityKey, /sku/);
  assert.equal(sameFlavour.duplicateGroups[0].rows[0].productName, "Whey");
  assert.equal(sameFlavour.duplicateGroups[0].rows[0].brand, "Per4m Nutrition");
  assert.equal(sameFlavour.duplicateGroups[0].rows[0].supplier, "Active Sports");
  assert.equal(sameFlavour.duplicateGroups[0].rows[0].sku, "SKU-A");
  assert.equal(sameFlavour.duplicateGroups[0].rows[0].barcode, "12345678");
  assert.equal(sameFlavour.duplicateGroups[0].rows[0].variant, "Chocolate");
  assert.equal(sameFlavour.duplicateGroups[0].rows[0].size, "2kg");
  assert.equal(sameFlavour.duplicateGroups[0].rows[0].stock, "available");
  assert.equal(sameFlavour.duplicateGroups[0].rows[0].costPriceMinor, 2000);
  assert.equal(sameFlavour.duplicateGroups[0].rows[0].vatRate, .2);
  const sameSkuDifferentCost = prepareActiveSportsImport(csv({ ...record, "Supplier SKU": "SKU-C" }, { ...record, "Supplier SKU": "SKU-C", "Trade Cost ex VAT": "21.00" }));
  assert.equal(sameSkuDifferentCost.duplicateGroups[0].identical, false);
  assert.equal(sameSkuDifferentCost.errors.some(error => error.reason.includes("Conflicting duplicate identity")), true);
  const chosen = prepareActiveSportsImport(csv({ ...record, "Supplier SKU": "SKU-C" }, { ...record, "Supplier SKU": "SKU-C", "Trade Cost ex VAT": "21.00" }), { duplicateChoices: { [sameSkuDifferentCost.duplicateGroups[0].identityKey]: 3 } });
  assert.equal(chosen.errors.some(error => error.reason.includes("Conflicting duplicate identity")), false);
  assert.deepEqual(chosen.duplicateGroups[0].autoIgnoredRows, [2]);
  assert.equal(chosen.rows[0].currentBoldTradeCostExVatMinor, 2100);
  const duplicateBarcode = prepareActiveSportsImport(csv({ ...record, Barcode: "12345678", "Supplier SKU": "SKU-D" }, { ...record, Barcode: "12345678", "Supplier SKU": "SKU-D" }));
  assert.equal(duplicateBarcode.duplicateGroups[0].identical, true);
  const duplicateSku = prepareActiveSportsImport(csv({ ...record, "Supplier SKU": "SKU-E" }, { ...record, "Supplier SKU": "SKU-E" }));
  assert.equal(duplicateSku.duplicateGroups[0].identical, true);
  const mixed = prepareActiveSportsImport(csv({ ...record, Barcode: "12345678", "Supplier SKU": "SKU-F" }, { ...record, Barcode: "12345678", "Supplier SKU": "SKU-G" }));
  assert.equal(mixed.duplicateGroups.length, 0);
});

test("catalogue validation preserves duplicate reports and exposes diagnostic failures", () => {
  const action = readFileSync("app/club/products/actions.ts", "utf8");
  assert.match(action, /syncActiveSportsCatalogueAction/);
  assert.match(action, /club_import_supplier_catalogue_v2/);
  const panel = readFileSync("components/club-supplier-pricing.tsx", "utf8");
  assert.match(panel, /Products updated/);
  assert.match(panel, /New products created/);
});

test("database duplicate validation returns every group with both source records", () => {
  const sql = readFileSync("supabase/migrations/2026-10-17-active-sports-pricing-reconciliation.sql", "utf8");
  assert.match(sql, /duplicate_diagnostics/);
  assert.match(sql, /seen_records/);
  assert.match(sql, /seen_rows/);
  assert.match(sql, /jsonb_build_object\('identityKey'/);
  assert.match(sql, /jsonb_build_array\(seen_records/);
  assert.match(sql, /jsonb_array_length\(duplicate_diagnostics\)>0/);
  const forward = readFileSync("supabase/migrations/2026-10-18-active-sports-duplicate-diagnostics.sql", "utf8");
  assert.match(forward, /create or replace function public\.club_reconcile_active_sports/);
  assert.match(forward, /duplicate_diagnostics/);
  assert.match(forward, /seen_records/);
  assert.match(forward, /grant execute on function public\.club_reconcile_active_sports/);
});

test("supplier uniqueness follows canonical identity instead of SKU alone", () => {
  const sql = readFileSync("supabase/migrations/2026-10-19-active-sports-identity-uniqueness.sql", "utf8");
  assert.match(sql, /drop index if exists public\.club_supplier_products_sku_uq/);
  assert.match(sql, /club_supplier_products_identity_uq/);
  assert.match(sql, /organisation_id, supplier_id, import_identity/);
  assert.match(sql, /existing duplicate identity groups require reconciliation/);
});

test("large publishes upsert each parent once and use scoped scan indexes", () => {
  const sql = readFileSync("supabase/migrations/2026-10-20-active-sports-publish-performance.sql", "utf8");
  assert.match(sql, /parent_keys_done/);
  assert.match(sql, /if not \(v_parent_key=any\(parent_keys_done\)\)/);
  assert.match(sql, /club_supplier_parents_org_supplier_active_idx/);
  assert.match(sql, /club_supplier_products_org_supplier_active_idx/);
  assert.match(sql, /create or replace function public\.club_reconcile_active_sports/);
});

test("reconciliation profiling exposes stage timings for Supabase diagnosis", () => {
  const sql = readFileSync("supabase/migrations/2026-10-21-active-sports-reconcile-profiling.sql", "utf8");
  assert.match(sql, /raise notice '\[active-sports\] csv load/);
  assert.match(sql, /supplier product upsert/);
  assert.match(sql, /availability and retirement/);
  assert.match(sql, /publication/);
  assert.match(sql, /stageTimingsMs/);
  assert.match(sql, /totalMs/);
});

test("supplier import jobs provide worker, retry and persisted progress entrypoints", () => {
  const sql = readFileSync("supabase/migrations/2026-10-23-supplier-import-worker.sql", "utf8");
  assert.match(sql, /club_run_supplier_import_job/);
  assert.match(sql, /club_retry_supplier_import_job/);
  assert.match(sql, /club_get_supplier_import_job/);
  assert.match(sql, /club_import_job_events/);
  assert.match(sql, /club_reconcile_active_sports\(j\.organisation_id/);
  assert.match(sql, /status='failed'/);
});

test("malformed costs, VAT, stock, missing facts and corrupt CSV fail closed", () => {
  for (const value of ["abc", "£abc", "-1", "10.001", "1e3", "1.2.3", ""]) assert.ok(prepareActiveSportsImport(csv({ ...record, "Trade Cost ex VAT": value })).errors.length, value);
  for (const value of ["twenty", "-20", "120%", "20%%"]) assert.ok(prepareActiveSportsImport(csv({ ...record, "VAT Rate": value })).errors.length, value);
  for (const value of ["unknown", "maybe", ""]) assert.ok(prepareActiveSportsImport(csv({ ...record, "Supplier Stock": value })).errors.length);
  assert.ok(prepareActiveSportsImport(csv({ ...record, Brand: "" })).errors.length);
  assert.ok(prepareActiveSportsImport(csv(record) + ',"unclosed').errors.length);
  assert.ok(parseActiveSportsCommercialFields({ "Trade Cost ex VAT": "10", "VAT Rate": "20%", "VAT Treatment": "VAT free" }).errors.length);
});

test("commercial columns stay aligned after rejected source rows; spreadsheet retail is not required", () => {
  const parsed = prepareActiveSportsImport(csv({ ...record, "Parent Product": "", "Trade Cost ex VAT": "99" }, { ...record, "Trade Cost ex VAT": "12.34" }));
  assert.equal(parsed.rows[0].currentBoldTradeCostExVatMinor, 1234);
  assert.equal(prepareActiveSportsImport(csv(record)).errors.length, 0);
});

test("supplier case is a distinct sales unit; unavailable sibling cannot be selected for ordering", () => {
  const parent: DurableSupplierParentRow = { parentKey: "p", supplierId: "s", supplierName: "Active Sports", memberOrderable: true, name: "Case", variants: [{ id: "v1", clubProductId: "canonical1", supplierId: "s", parentKey: "p", flavour: "Chocolate", size: "12 x 60g", stockStatus: "available", retailPriceMinor: 2900, packQuantity: 12, memberOrderableUnit: "case" }, { id: "v2", clubProductId: "canonical2", supplierId: "s", parentKey: "p", flavour: "Vanilla", stockStatus: "unavailable", retailPriceMinor: 2900 }] };
  const products = durableSupplierRowsToProducts([parent], "org");
  assert.equal(products.length, 2); assert.equal(products[0].stockTracked, false); assert.equal(products[0].variantOptions.orderUnit, "case"); assert.equal(products[0].sellPriceMinor, 2900);
  assert.equal(supplierOrderable(products[1]), false);
  assert.equal(supplierVariantOrderable({ id: "s", name: "Active Sports", memberOrderable: true }, parent.variants[1]), false);
  assert.equal(durableSupplierRowsToProducts([{ ...parent, variants: [parent.variants[1]] }], "org").length, 0);
  for (const product of products) for (const field of ["trade_cost_minor", "vat_rate", "costPriceMinor", "manual_price", "cost_history"]) assert.equal(field in product, false);
  assert.equal(durableSupplierRowsToProducts([{ ...parent, variants: [{ ...parent.variants[0], localStockTracked: true }] }], "org")[0].stockTracked, true);
  const prepared = prepareActiveSportsImport(csv({ ...record, "Pack Qty": "12", "Member Order Unit": "Case" }));
  assert.equal(prepared.rows[0].packQuantity, 12);
  assert.equal(prepared.rows[0].currentBoldTradeCostExVatMinor, 2000);
});

test("supplier availability is resolved per exact variant and local stock overrides supplier OOS", () => {
  const parent: DurableSupplierParentRow = { parentKey: "scitec-professional", supplierId: "active", supplierName: "Active Sports", memberOrderable: true, brand: "Scitec Nutrition", name: "100% Whey Protein Professional", variants: [
    { id: "choc", supplierId: "active", parentKey: "scitec-professional", size: "780g", flavour: "Chocolate", stockStatus: "available", retailPriceMinor: 3000 },
    { id: "banana", supplierId: "active", parentKey: "scitec-professional", size: "780g", flavour: "Banana", stockStatus: "out of stock" as any, retailPriceMinor: 3000 },
    { id: "local-banana", clubProductId: "local-banana", supplierId: "active", parentKey: "scitec-professional", size: "1816g", flavour: "Banana", stockStatus: "out-of-stock" as any, localStockTracked: true, retailPriceMinor: 5000 },
  ] };
  const products = durableSupplierRowsToProducts([parent], "org");
  assert.equal(supplierOrderable(products.find(product => product.id === "banana")!), false);
  assert.equal(supplierOrderable(products.find(product => product.id === "choc")!), true);
  assert.equal(products.find(product => product.id === "local-banana")?.supplierMemberOrderable, false);
  assert.equal(resolveMemberProductAvailability({ availableLocalQuantity: 1, supplierOrderable: false }), "IN_GYM");
});

test("Scitec whey family image migration keeps Professional and Isolate distinct", () => {
  const sql = readFileSync("supabase/migrations/2026-09-15-fix-scitec-whey-family-images.sql", "utf8");
  assert.match(sql, /scitech-whey-isolate-2000g_4\.jpg/);
  assert.match(sql, /scitec-100-whey-1816g\.jpg/);
  assert.match(sql, /pp\.name='100% Whey Isolate'/);
  assert.match(sql, /pp\.name='100% Whey Protein Professional'/);
  assert.doesNotMatch(sql, /set name=/);
});

test("Active Sports linking refreshes supplier-managed media from parent or variant images", () => {
  const sql = readFileSync("supabase/migrations/2026-11-14-active-sports-image-sync.sql", "utf8");
  assert.match(sql, /parent_image_url/);
  assert.match(sql, /variant_image_url/);
  assert.match(sql, /media=case when v_image is null then media else jsonb_build_object\('url',v_image\)/);
  assert.match(sql, /coalesce\(nullif\(btrim\(sp\.variant_image_url\),''\), nullif\(btrim\(pp\.parent_image_url\),''\)\)/);
  assert.match(sql, /~\* '\^https\?:\/\/'/);
  assert.match(sql, /not sp\.manual_price then v_price else sell_price_minor/);
  assert.match(sql, /stock_tracked,[\s\S]*?false/);
});

test("Active Sports image sync treats current valid supplier imagery as authoritative", () => {
  const sql = readFileSync("supabase/migrations/2026-09-17-active-sports-authoritative-image-sync.sql", "utf8");
  assert.match(sql, /set media=jsonb_build_object\('url',v_url\)/);
  assert.match(sql, /set media=jsonb_build_object\('url',btrim\(new\.parent_image_url\)\)/);
  assert.match(sql, /coalesce\(nullif\(sp\.variant_image_url,''\),nullif\(pp\.parent_image_url,''\)\)/);
  assert.doesNotMatch(sql, /case when coalesce\(cp\.media->>'url'/);
  assert.match(sql, /revoke all on function public\.club_sync_supplier_commerce_media\(\)/);
});

test("supplier projection carries exact status and current media onto linked commerce rows", () => {
  const parent: DurableSupplierParentRow = { parentKey: "scitec-professional", supplierId: "active", supplierName: "Active Sports", memberOrderable: true, brand: "Scitec Nutrition", name: "100% Whey Protein Professional", imageReference: "https://img.test/professional.jpg", variants: [
    { id: "banana", clubProductId: "commerce-banana", supplierId: "active", parentKey: "scitec-professional", size: "780g", flavour: "Banana", stockStatus: "unavailable", retailPriceMinor: 3000 },
    { id: "chocolate", clubProductId: "commerce-chocolate", supplierId: "active", parentKey: "scitec-professional", size: "780g", flavour: "Chocolate", stockStatus: "available", retailPriceMinor: 3000 },
  ] };
  const local = [
    { id: "commerce-banana", organisationId: "org", name: parent.name, active: true, stockTracked: false, sellPriceMinor: 3000, currency: "GBP", supplierReference: "supplier_product:banana", media: { url: "https://old.test/red.jpg" }, createdAt: "", updatedAt: "" },
    { id: "commerce-chocolate", organisationId: "org", name: parent.name, active: true, stockTracked: false, sellPriceMinor: 3000, currency: "GBP", supplierReference: "supplier_product:chocolate", media: { url: "https://old.test/red.jpg" }, createdAt: "", updatedAt: "" },
  ] as any;
  const products = buildClubShopProductUniverse(local, [parent], "org");
  assert.equal(products.find(product => product.id === "commerce-banana")?.supplierAvailabilityStatus, "unavailable");
  assert.equal(products.find(product => product.id === "commerce-chocolate")?.supplierAvailabilityStatus, "available");
  assert.equal(products.find(product => product.id === "commerce-banana")?.media?.url, "https://img.test/professional.jpg");
  assert.equal(products.find(product => product.id === "commerce-chocolate")?.media?.url, "https://img.test/professional.jpg");
});

test("historical Active Sports links match by legacy SKU and replace stale family media", () => {
  const rows: DurableSupplierParentRow[] = [
    { parentKey: "scitec-professional", supplierId: "active", supplierName: "Active Sports", memberOrderable: true, brand: "Scitec Nutrition", name: "100% Whey Protein Professional", imageReference: "https://img.test/professional-red.jpg", variants: [
      { id: "sp-banana", supplierId: "active", parentKey: "scitec-professional", supplierSku: "SC-BANANA", size: "780g", flavour: "Banana", stockStatus: "unavailable", retailPriceMinor: 3000 },
      { id: "sp-chocolate", supplierId: "active", parentKey: "scitec-professional", supplierSku: "SC-CHOC", size: "780g", flavour: "Chocolate", stockStatus: "available", retailPriceMinor: 3000 },
    ] },
    { parentKey: "scitec-isolate", supplierId: "active", supplierName: "Active Sports", memberOrderable: true, brand: "Scitec Nutrition", name: "100% Whey Isolate", imageReference: "https://www.activesportstrade.co.uk/images/XL/scitech-whey-isolate-2000g_4.jpg", variants: [{ id: "sp-isolate", supplierId: "active", parentKey: "scitec-isolate", supplierSku: "SC-ISO", size: "2000g", flavour: "Chocolate", stockStatus: "available", retailPriceMinor: 4000 }] },
    { parentKey: "scitec-radical", supplierId: "active", supplierName: "Active Sports", memberOrderable: true, brand: "Scitec Nutrition", name: "Radical Whey", imageReference: "https://www.activesportstrade.co.uk/images/XL/scitec-radical-whey-2000g.jpg", variants: [{ id: "sp-radical", supplierId: "active", parentKey: "scitec-radical", supplierSku: "SC-RAD", size: "2000g", flavour: "Chocolate", stockStatus: "available", retailPriceMinor: 3500 }] },
  ];
  const base = (id: string, name: string, sku: string, image: string) => ({ id, organisationId: "org", name, brand: "Scitec Nutrition", active: true, stockTracked: false, sku, supplierReference: sku, sellPriceMinor: 3000, currency: "GBP", media: { url: image }, createdAt: "", updatedAt: "" } as any);
  const products = buildClubShopProductUniverse([
    base("legacy-banana", rows[0].name, "SC-BANANA", "https://old.test/red.jpg"),
    base("legacy-banana-duplicate", rows[0].name, "SC-BANANA", "https://older.test/red.jpg"),
    base("legacy-chocolate", rows[0].name, "SC-CHOC", "https://old.test/red.jpg"),
    base("legacy-isolate", rows[1].name, "SC-ISO", "https://old.test/red.jpg"),
    base("legacy-radical", rows[2].name, "SC-RAD", "https://old.test/red.jpg"),
  ], rows, "org");
  const banana = products.find(product => product.id === "legacy-banana")!;
  const chocolate = products.find(product => product.id === "legacy-chocolate")!;
  assert.equal(products.filter(product => product.sku === "SC-BANANA").length, 1);
  assert.equal(banana.supplierAvailabilityStatus, "unavailable");
  assert.equal(banana.supplierMemberOrderable, false);
  assert.equal(chocolate.supplierAvailabilityStatus, "available");
  assert.equal(chocolate.supplierMemberOrderable, true);
  assert.equal(products.find(product => product.id === "legacy-isolate")?.media?.url, "https://www.activesportstrade.co.uk/images/XL/scitech-whey-isolate-2000g_4.jpg");
  assert.equal(products.find(product => product.id === "legacy-radical")?.media?.url, "https://www.activesportstrade.co.uk/images/XL/scitec-radical-whey-2000g.jpg");
  assert.equal(products.find(product => product.id === "legacy-banana")?.media?.url, "https://img.test/professional-red.jpg");
});

test("legacy links without a supplier reference match by exact variant facts", () => {
  const row: DurableSupplierParentRow = { parentKey: "abe", supplierId: "active", supplierName: "Active Sports", memberOrderable: true, brand: "ABE", name: "Pump", variants: [{ id: "supplier-variant", supplierId: "active", parentKey: "abe", size: "30 servings", flavour: "Blue", stockStatus: "unavailable", retailPriceMinor: 2000 }, { id: "supplier-available", supplierId: "active", parentKey: "abe", size: "30 servings", flavour: "Red", stockStatus: "available", retailPriceMinor: 2000 }] };
  const local = { id: "old-commerce-id", organisationId: "org", name: "Pump", brand: "ABE", active: true, stockTracked: false, sellPriceMinor: 2000, currency: "GBP", variantOptions: { size: "30 servings", flavour: "Blue" }, createdAt: "", updatedAt: "" } as any;
  const products = buildClubShopProductUniverse([local], [row], "org");
  assert.equal(products.length, 2);
  assert.equal(products.find(product => product.id === "old-commerce-id")?.supplierAvailabilityStatus, "unavailable");
});

test("production Scitec identifiers project exact status and media onto the live commerce rows", () => {
  const parent: DurableSupplierParentRow = { parentKey: "scitec-professional", supplierId: "active-sports", supplierName: "Active Sports", memberOrderable: true, brand: "Scitec Nutrition", name: "100% Whey Protein Professional", imageReference: "https://www.activesportstrade.co.uk/images/XL/scitech-100-whey-1816g.jpg", variants: [
    { id: "ca65565f-300d-4330-84b7-97a9ef55cee9", clubProductId: "1b47df7b-f936-47c8-afd6-0ac3f5c0322f", supplierId: "active-sports", parentKey: "scitec-professional", size: "780g", flavour: "Banana", stockStatus: "unavailable", retailPriceMinor: 3000 },
    { id: "1d80d685-f0df-4496-811c-a4fd0c718d33", clubProductId: "ca8601dd-4c5b-4a55-8496-0f7ec3c59005", supplierId: "active-sports", parentKey: "scitec-professional", size: "780g", flavour: "Chocolate", stockStatus: "available", retailPriceMinor: 3000 },
  ] };
  const base = (id: string, reference: string) => ({ id, organisationId: "org", name: parent.name, brand: parent.brand, active: true, stockTracked: false, sellPriceMinor: 3000, currency: "GBP", supplierReference: reference, media: { url: "https://m.media-amazon.com/images/I/71bN8dWgz%2BL._AC_SL1500_.jpg" }, createdAt: "", updatedAt: "" } as any);
  const products = buildClubShopProductUniverse([
    base("1b47df7b-f936-47c8-afd6-0ac3f5c0322f", "supplier_product:ca65565f-300d-4330-84b7-97a9ef55cee9"),
    base("ca8601dd-4c5b-4a55-8496-0f7ec3c59005", "supplier_product:1d80d685-f0df-4496-811c-a4fd0c718d33"),
  ], [parent], "org");
  const banana = products.find(product => product.id === "1b47df7b-f936-47c8-afd6-0ac3f5c0322f")!;
  const chocolate = products.find(product => product.id === "ca8601dd-4c5b-4a55-8496-0f7ec3c59005")!;
  assert.equal(products.filter(product => product.id === banana.id).length, 1);
  assert.deepEqual({ id: banana.id, supplierReference: banana.supplierReference, status: banana.supplierAvailabilityStatus, memberOrderable: banana.supplierMemberOrderable, url: banana.media?.url }, { id: "1b47df7b-f936-47c8-afd6-0ac3f5c0322f", supplierReference: "supplier_product:ca65565f-300d-4330-84b7-97a9ef55cee9", status: "unavailable", memberOrderable: false, url: "https://www.activesportstrade.co.uk/images/XL/scitech-100-whey-1816g.jpg" });
  assert.equal(chocolate.supplierAvailabilityStatus, "available");
  assert.equal(chocolate.supplierMemberOrderable, true);
  assert.equal(chocolate.media?.url, "https://www.activesportstrade.co.uk/images/XL/scitech-100-whey-1816g.jpg");
});

test("full Scitec families retain exact availability and family media through presentation", () => {
  const status = (flavour: string) => flavour === "Banana" ? "unavailable" as const : "available" as const;
  const professionalFlavours = ["Banana", "Chocolate", "Chocolate Cookies & Cream", "Chocolate Hazelnut", "Coconut", "Ice Coffee", "Lemon Cheesecake", "Pistachio White Chocolate", "Salted Caramel", "Strawberry", "Vanilla", "White Chocolate"];
  const parent = (parentKey: string, name: string, imageReference: string, sizes: Array<[string, string[]]>) => ({ parentKey, supplierId: "active-sports", supplierName: "Active Sports", memberOrderable: true, brand: "Scitec Nutrition", name, imageReference, variants: sizes.flatMap(([size, flavours]) => flavours.map((flavour, index) => ({ id: `${parentKey}-${size}-${index}`, supplierId: "active-sports", parentKey, size, flavour, stockStatus: name.includes("Professional") ? status(flavour) : "available", retailPriceMinor: 3000 }))) });
  const professional = parent("professional", "100% Whey Protein Professional", "https://www.activesportstrade.co.uk/images/XL/scitech-100-whey-1816g.jpg", [["780g", professionalFlavours], ["1816g", ["Banana", "Chocolate"]], ["4000g", ["Chocolate"]]]);
  const isolate = parent("isolate", "100% Whey Isolate", "https://www.activesportstrade.co.uk/images/XL/scitech-whey-isolate-2000g_4.jpg", [["1816g", ["Chocolate", "Vanilla"]], ["700g", ["Chocolate"]]]);
  const radical = parent("radical", "Radical Whey", "https://www.activesportstrade.co.uk/images/XL/scitec-radical-whey-2000g.jpg", [["2000g", ["Chocolate", "Vanilla", "Strawberry", "Banana", "Cookies"]]]);
  const stale = (id: string, name: string, size: string, flavour: string, image: string) => ({ id, organisationId: "org", name, brand: "Scitec Nutrition", active: true, stockTracked: false, sellPriceMinor: 3000, currency: "GBP", supplierReference: `supplier_product:${id}`, variantOptions: { size, flavour, orderUnit: "Tub" }, media: { url: image }, createdAt: "", updatedAt: "" } as any);
  const rows = [professional, isolate, radical];
  (professional.variants as Array<any>)[0].clubProductId = "1b47df7b-f936-47c8-afd6-0ac3f5c0322f";
  (professional.variants as Array<any>)[1].clubProductId = "ca8601dd-4c5b-4a55-8496-0f7ec3c59005";
  const local = [
    stale("1b47df7b-f936-47c8-afd6-0ac3f5c0322f", professional.name, "780g", "Banana", "https://old.test/red.jpg"),
    stale("ca8601dd-4c5b-4a55-8496-0f7ec3c59005", professional.name, "780g", "Chocolate", "https://old.test/red.jpg"),
    ...isolate.variants.map(variant => { const id = `legacy-${variant.id}`; (variant as any).clubProductId = id; return stale(id, isolate.name, variant.size!, variant.flavour!, "https://m.media-amazon.com/images/I/71bN8dWgz%2BL._AC_SL1500_.jpg"); }),
    ...radical.variants.map(variant => { const id = `legacy-${variant.id}`; (variant as any).clubProductId = id; return stale(id, radical.name, variant.size!, variant.flavour!, "https://m.media-amazon.com/images/I/71bN8dWgz%2BL._AC_SL1500_.jpg"); }),
  ];
  const products = buildClubShopProductUniverse(local, rows, "org");
  const availability = Object.fromEntries(products.map(product => [product.id, product.supplierAvailabilityStatus === "available" ? "SUPPLIER_ORDER" : "UNAVAILABLE"]));
  const families = groupProductFamilies(products, [], "org", availability);
  const professionalCard = families.find(card => card.label === professional.name)!;
  const choices = memberVariantChoices(professionalCard.variants, { size: "780g" }, product => availability[product.id] !== "UNAVAILABLE");
  const flavourControl = choices.controls.find(control => control.key === "flavour");
  assert.ok(professionalCard);
  assert.equal(flavourControl?.values.some(option => option.value === "Banana"), false);
  assert.equal(flavourControl?.values.some(option => option.value === "Chocolate"), true);
  assert.equal(families.find(card => card.label === isolate.name)?.variants[0].media?.url, "https://www.activesportstrade.co.uk/images/XL/scitech-whey-isolate-2000g_4.jpg");
  assert.equal(families.find(card => card.label === radical.name)?.variants[0].media?.url, "https://www.activesportstrade.co.uk/images/XL/scitec-radical-whey-2000g.jpg");
});

test("supplier diagnostics are opt-in and restricted to senior staff", async () => {
  const source = await (await import("node:fs/promises")).readFile("app/club/shop/page.tsx", "utf8");
  assert.match(source, /params\?\.supplierDebug === "1"/);
  assert.match(source, /loaded\.role === "owner" \|\| loaded\.role === "gym_admin"/);
  assert.match(source, /R12_SUPPLIER_DEBUG/);
  assert.match(source, /rawSupplierDurableData/);
  assert.match(source, /finalUniverseData/);
  assert.match(source, /professional780gFlavours/);
});

test("database reconciliation protects permissions, audited manual pricing, idempotency and local stock", () => {
  const sql = readFileSync("supabase/migrations/2026-10-17-active-sports-pricing-reconciliation.sql", "utf8");
  assert.match(sql, /p_expected_revision is distinct from revision/);
  assert.match(sql, /pg_advisory_xact_lock/);
  assert.match(sql, /prior=payload and o.import_identity=identity_key then unchanged/);
  assert.match(sql, /supplierSku.*variant.*size/);
  assert.doesNotMatch(sql, /barcode_seen/);
  assert.match(sql, /if not new.manual_price then new.retail_price_minor:=floor_minor/);
  assert.match(sql, /retail_price_minor=p_retail_price_minor,manual_price=true/);
  assert.match(sql, /insert into public.club_supplier_variant_costs/);
  assert.match(sql, /club_guard_supplier_order_item before insert/);
  assert.match(sql, /offer.availability_status<>'available'/);
  assert.doesNotMatch(sql, /(?:insert into|update|delete from) public.club_(?:inventory|stock_movements)\b/);
  for (const name of ["club_reconcile_active_sports", "club_set_supplier_variant_retail_price", "club_list_supplier_pricing"]) {
    const fn = sql.slice(sql.indexOf(`create or replace function public.${name}`)).split("end; $$;")[0];
    assert.match(fn, /auth.uid\(\) is null/); assert.match(fn, /supplier.catalogue_manage/); assert.match(fn, /commerce.pricing_manage/); assert.match(fn, /set search_path=pg_catalog,public/);
  }
  const memberRead = sql.slice(sql.indexOf("create or replace function public.club_list_member_supplier_catalogue")).split("$$;")[0];
  assert.doesNotMatch(memberRead, /trade_cost|wholesale_cost|supplied_vat|manual_price|cost_history/);
  assert.match(memberRead, /available\.availability_status='available'/);
});

test("canonical supplier catalogue query is restored with staff role authorization", () => {
  const sql = readFileSync("supabase/migrations/2026-09-18-restore-member-supplier-catalogue-query.sql", "utf8");
  assert.match(sql, /club_list_member_supplier_catalogue/);
  assert.match(sql, /coalesce\(\(select p\.retail_price_minor/);
  assert.doesNotMatch(sql, /s\.member_orderable\s*$/m);
  assert.doesNotMatch(sql, /available\.availability_status='available'/);
  assert.match(sql, /m\.role in \('member','gym_staff','gym_admin','owner'\)/);
});

test("supplier catalogue discovery does not require sellable or local availability filters", () => {
  const sql = readFileSync("supabase/migrations/2026-09-19-restore-supplier-availability-projection.sql", "utf8");
  assert.doesNotMatch(sql, /s\.member_orderable\s+and\s+exists/);
  assert.doesNotMatch(sql, /available\.availability_status='available'/);
  assert.doesNotMatch(sql, /available\.sellable/);
  assert.match(sql, /sp\.availability_status/);
  assert.match(sql, /m\.role in \('member','gym_staff','gym_admin','owner'\)/);
});

test("Madhouse Active Sports supplier remains member-orderable across importer upserts", () => {
  const sql = readFileSync("supabase/migrations/2026-09-20-enable-active-sports-member-ordering.sql", "utf8");
  assert.match(sql, /fa44592a-1593-4ad3-a621-63a4a4bcbceb/);
  assert.match(sql, /set member_orderable=true/);
  assert.match(sql, /club_keep_madhouse_active_sports_orderable/);
  assert.match(sql, /before insert or update of name,organisation_id,member_orderable/);
  assert.doesNotMatch(sql, /update public\.club_suppliers[\s\S]*where organisation_id is null/);
});

test("member selector chooses size first and hides dead flavour choices", async () => {
  const { memberVariantChoices } = await import("../lib/club-product-families");
  const base = { id: "one", organisationId: "org", name: "Whey", active: true, stockTracked: false, sellPriceMinor: 2900, currency: "GBP", createdAt: "", updatedAt: "" };
  const variants = [{ ...base, variantOptions: { size: "2kg", flavour: "Chocolate", orderUnit: "tub" } }, { ...base, id: "out", variantOptions: { size: "2kg", flavour: "Vanilla", orderUnit: "tub" } }, { ...base, id: "three", variantOptions: { size: "1kg", flavour: "Banana", orderUnit: "tub" } }];
  const canOrder = (product: { id: string }) => product.id !== "out";
  assert.deepEqual(memberVariantChoices(variants, {}, canOrder).controls.map(control => control.key), ["size"]);
  const choices = memberVariantChoices(variants, { size: "2kg" }, canOrder);
  assert.deepEqual(choices.controls.find(control => control.key === "flavour")?.values, [{ value: "Chocolate", disabled: false }]);
  assert.equal(memberVariantChoices(variants, { size: "1kg", flavour: "Chocolate" }, canOrder).resolved?.id, "three");
});

test("offline CLI validates the actual CSV contract and returns a failing status for rejected rows", async () => {
  const { mkdtempSync, writeFileSync, readFileSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os"); const { join } = await import("node:path"); const { spawnSync } = await import("node:child_process");
  const directory = mkdtempSync(join(tmpdir(), "active-sports-test-"));
  try {
    const input = join(directory, "fixture.csv"); const output = join(directory, "report.json");
    writeFileSync(input, csv(record));
    const good = spawnSync(process.execPath, ["--import", "tsx", "scripts/active-sports-dry-run.ts", input, output], { encoding: "utf8" });
    assert.equal(good.status, 0, good.stderr);
    assert.equal(JSON.parse(readFileSync(output, "utf8")).supplierOrderableVariants, 1);
    writeFileSync(input, csv({ ...record, "Trade Cost ex VAT": "invalid" }));
    const bad = spawnSync(process.execPath, ["--import", "tsx", "scripts/active-sports-dry-run.ts", input, output], { encoding: "utf8" });
    assert.equal(bad.status, 1); assert.ok(JSON.parse(readFileSync(output, "utf8")).rejectedRows > 0);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test("supplier import queue retains a protected worker for explicitly queued jobs", async () => {
  const { readFileSync } = await import("node:fs");
  const migration = readFileSync("supabase/migrations/2026-10-24-supplier-import-worker-trigger.sql", "utf8");
  const route = readFileSync("app/api/internal/supplier-import-worker/route.ts", "utf8");
  const worker = readFileSync("lib/supplier-import-worker.ts", "utf8");
  assert.match(migration, /club_claim_supplier_import_jobs/);
  assert.match(migration, /for update skip locked/i);
  assert.match(route, /runQueuedSupplierImportWorker/);
  assert.match(route, /verifyInternalWorkerAuth/);
  assert.match(route, /process\.env\.CRON_SECRET/);
  assert.match(worker, /club_run_supplier_import_job/);
});

test("Active Sports uses the direct weekly catalogue synchroniser", async () => {
  const action = readFileSync("app/club/products/actions.ts", "utf8");
  assert.match(action, /club_import_supplier_catalogue_v2/);
  assert.doesNotMatch(action, /club_enqueue_supplier_import_job/);
  assert.doesNotMatch(action, /runQueuedSupplierImportWorker/);
  assert.match(action, /club_reconcile_active_sports_stock_exceptions/);
});

test("worker failure response preserves the original error value", () => {
  const worker = readFileSync("lib/supplier-import-worker.ts", "utf8");
  assert.match(worker, /failed: 1, error, results: \[\]/);
  assert.doesNotMatch(worker, /failed: 1, error: .*String\(error\)/);
});

test("claim RPC aggregates returned UUIDs into its uuid array", () => {
  const sql = readFileSync("supabase/migrations/2026-10-25-fix-import-job-claim-array.sql", "utf8");
  assert.match(sql, /select coalesce\(array_agg\(id\), '\{\}'::uuid\[\]\) into ids from claimed/i);
  assert.doesNotMatch(sql, /returning j\.id into ids/i);
});

test("worker completion requires an explicit valid terminal payload", () => {
  const worker = readFileSync("lib/supplier-import-worker.ts", "utf8");
  assert.match(worker, /value\.status !== "completed"/);
  assert.match(worker, /typeof value\.jobId !== "string"/);
  assert.match(worker, /!\("summary" in value\)/);
  assert.match(worker, /status: payload\?\.status \?\? null/);
});

test("failed worker payload is promoted without replacing its RPC details", () => {
  const worker = readFileSync("lib/supplier-import-worker.ts", "utf8");
  assert.match(worker, /error: firstFailure \? \(firstFailure\.result \?\? firstFailure\.error\)/);
  assert.match(worker, /validationError: firstFailure\?\.validationError/);
});

test("worker qualifies stage column and PL/pgSQL variable", () => {
  const sql = readFileSync("supabase/migrations/2026-10-28-fix-worker-stage-ambiguity.sql", "utf8");
  assert.match(sql, /update public\.club_import_job_events e/);
  assert.match(sql, /e2\.stage=worker\.stage/);
});

test("reconciliation stages supplier products before row matching", () => {
  const sql = readFileSync("supabase/migrations/2026-10-30-stage-supplier-products.sql", "utf8");
  assert.match(sql, /create temporary table worker_supplier_products/i);
  assert.match(sql, /create index worker_supplier_products_identity_idx/i);
  assert.match(sql, /from worker_supplier_products sp/);
});

test("worker persists reconciliation stage timings returned by the RPC", () => {
  const worker = readFileSync("lib/supplier-import-worker.ts", "utf8");
  assert.match(worker, /stageTimingsMs/);
  assert.match(worker, /reconciliation stage completed/);
  assert.match(worker, /durationMs/);
});

test("reconciliation writes each completed stage immediately", () => {
  const sql = readFileSync("supabase/migrations/2026-10-31-reconcile-stage-logging.sql", "utf8");
  for (const stage of ["snapshot complete", "identity matching complete", "duplicate handling complete", "reconciliation complete", "pricing complete", "publish complete"]) assert.match(sql, new RegExp(stage));
  assert.match(sql, /insert into public\.club_import_job_logs/);
});

test("reconciliation persists statement-level timings immediately", () => {
  const sql = readFileSync("supabase/migrations/2026-11-01-reconcile-statement-timings.sql", "utf8");
  assert.match(sql, /supplier identity match/);
  assert.match(sql, /stage supplier products/);
  assert.match(sql, /prior supplier projection/);
  assert.match(sql, /statement completed/);
});

test("statement timing instrumentation emits one match and projection entry", () => {
  const sql = readFileSync("supabase/migrations/2026-11-02-reduce-statement-timing-volume.sql", "utf8");
  assert.match(sql, /match_logged boolean/);
  assert.match(sql, /prior_logged boolean/);
  assert.match(sql, /not match_logged/);
  assert.match(sql, /not prior_logged/);
});

test("remaining reconciliation statements have one-shot timing checkpoints", () => {
  const sql = readFileSync("supabase/migrations/2026-11-03-reconcile-remaining-statement-timings.sql", "utf8");
  for (const statement of ["parent product upsert", "supplier variant insert or update", "commerce product lookup or creation", "availability and retirement queries", "publication updates"]) assert.match(sql, new RegExp(statement));
  assert.match(sql, /parent_logged boolean/);
  assert.match(sql, /publication_logged boolean/);
});

test("post-reconciliation operations have completion checkpoints", () => {
  const sql = readFileSync("supabase/migrations/2026-11-04-post-reconciliation-timings.sql", "utf8");
  for (const marker of ["post-reconciliation result construction complete", "retire unavailable supplier variants complete", "retire unavailable parent products complete", "supplier publication flag update complete", "supplier import batch insert complete", "reconciliation function return reached"]) assert.match(sql, new RegExp(marker));
});

test("worker failure payload includes stage and SQL error context", () => {
  const sql = readFileSync("supabase/migrations/2026-10-27-import-worker-failure-details.sql", "utf8");
  assert.match(sql, /'status','failed'/);
  assert.match(sql, /'stage',coalesce\(stage/);
  assert.match(sql, /'sqlError',jsonb_build_object\('state',sqlstate/);
  assert.match(sql, /'failingProductCount',0/);
});

test("supplier default retail pricing rounds up to the next whole pound", () => {
  assert.equal(supplierPricing(1021, 0).recommendedFloorMinor, 1500);
  assert.equal(supplierPricing(2399, 0).recommendedFloorMinor, 3500);
  assert.equal(supplierPricing(5039, 0).recommendedFloorMinor, 7200);
  assert.equal(supplierPricing(6240, 0).recommendedFloorMinor, 9000);
});

test("Active Sports linker backfills generated prices without touching manual prices", () => {
  const migration = readFileSync(new URL("../supabase/migrations/2026-11-10-backfill-active-sports-generated-prices.sql", import.meta.url), "utf8");
  assert.match(migration, /sell_price_minor=case when not sp\.manual_price then v_price else sell_price_minor end/);
  assert.match(migration, /ceil\(round\(sp\.trade_cost_ex_vat_minor\*\(1\+coalesce\(sp\.supplied_vat_rate,0\.2\)\)\)\/70\.0\)\*100/);
});

test("shared family selector exposes persisted prices and real size/flavour choices", () => {
  const source = readFileSync(new URL("../components/club-product-family-selector.tsx", import.meta.url), "utf8");
  assert.match(source, /availableVariantPriceLabel\(card\.variants, availability\)/);
  assert.match(source, /club-family-option/);
  assert.match(source, /key !== "orderUnit"/);
  assert.doesNotMatch(source, /Price not set/);
});

test("supplier case pricing remains a case price and is never divided into singles", () => {
  const parent: DurableSupplierParentRow = { parentKey: "abe", supplierId: "active", supplierName: "Active Sports", memberOrderable: true, name: "ABE Pre Workout", variants: [{ id: "case", supplierId: "active", parentKey: "abe", size: "12 x 55g", flavour: "Blue Raspberry", packQuantity: 12, memberOrderableUnit: "case", stockStatus: "available", retailPriceMinor: 1500 }] };
  const product = durableSupplierRowsToProducts([parent], "org")[0];
  assert.equal(product.sellPriceMinor, 1500);
  assert.equal(product.variantOptions?.orderUnit, "case");
  assert.equal(product.variantOptions?.packQuantity, "12");
});

test("ABE formats remain separate families while same-format flavours stay grouped", async () => {
  const { groupProductFamilies } = await import("../lib/club-product-families");
  const base = { organisationId: "org", familyId: "active:abe", brand: "Applied Nutrition", active: true, stockTracked: false, currency: "GBP", sellPriceMinor: 1000, createdAt: "", updatedAt: "" };
  const products = [
    { ...base, id: "sachet", name: "ABE Pre Workout", variantOptions: { size: "1 x Single Serving Sachet 12.5g", orderUnit: "each" } },
    { ...base, id: "tub", name: "ABE Pre Workout", variantOptions: { size: "30 Servings 250g", orderUnit: "tub" } },
    { ...base, id: "shot100", name: "ABE Pre Workout", variantOptions: { size: "12 x 100ml", orderUnit: "case" } },
    { ...base, id: "shot60", name: "ABE Pre Workout", variantOptions: { size: "12 x 60ml", orderUnit: "case" } },
    { ...base, id: "choc", name: "ABE Pre Workout", variantOptions: { size: "30 Servings 250g", flavour: "Chocolate", orderUnit: "tub" } },
  ] as any;
  const cards = groupProductFamilies(products as any, [{ id: "active:abe", organisationId: "org", name: "ABE Pre Workout", active: true, sortPosition: 0 }], "org");
  assert.equal(cards.length, 4);
  assert.ok(cards.some(card => card.variants.length === 2));
});

test("Active Sports parent families group sizes while retaining variant choices", async () => {
  const { groupProductFamilies } = await import("../lib/club-product-families");
  const base = { organisationId: "org", familyId: "active:nxt-beef", brand: "NXT Nutrition", active: true, stockTracked: false, supplierMemberOrderable: true, supplierAvailabilityStatus: "available", currency: "GBP", createdAt: "", updatedAt: "" };
  const products = [
    { ...base, id: "540", name: "Beef Protein Isolate", sellPriceMinor: 2400, variantOptions: { size: "540g", orderUnit: "tub" } },
    { ...base, id: "1800", name: "Beef Protein Isolate", sellPriceMinor: 4200, variantOptions: { size: "1.8kg", orderUnit: "tub" } },
  ] as any;
  const cards = groupProductFamilies(products, [{ id: "active:nxt-beef", organisationId: "org", name: "Beef Protein Isolate", brand: "NXT Nutrition", active: true, sortPosition: 0 }], "org");
  assert.equal(cards.length, 1);
  assert.deepEqual(cards[0].variants.map(v => v.variantOptions?.size).sort(), ["1.8kg", "540g"]);
  assert.equal(cards[0].label, "Beef Protein Isolate");
});

test("dead supplier sizes and unavailable parents do not create customer controls", async () => {
  const { groupProductFamilies, memberVariantChoices } = await import("../lib/club-product-families");
  const base = { organisationId: "org", familyId: "active:p", brand: "Brand", name: "Powder", active: true, stockTracked: false, supplierMemberOrderable: true, currency: "GBP", sellPriceMinor: 2000, createdAt: "", updatedAt: "" };
  const products = [{ ...base, id: "live", variantOptions: { size: "540g", flavour: "Chocolate" } }, { ...base, id: "dead", sellPriceMinor: 2100, supplierAvailabilityStatus: "unavailable", variantOptions: { size: "1.8kg", flavour: "Vanilla" } }] as any;
  const availability = { live: "SUPPLIER_ORDER", dead: "UNAVAILABLE" };
  const cards = groupProductFamilies(products, [{ id: "active:p", organisationId: "org", name: "Powder", active: true, sortPosition: 0 }], "org", availability);
  assert.equal(cards.length, 1);
  const choices = memberVariantChoices(products, {}, product => availability[product.id as keyof typeof availability] !== "UNAVAILABLE");
  assert.deepEqual(choices.controls[0].values.map(value => value.value), ["540g"]);
});

test("Active Sports Monster Energy cases are excluded without affecting local or Scitec products", () => {
  const monster = { parentKey: "monster", supplierId: "s", supplierName: "Active Sports", memberOrderable: true, brand: "Monster Energy", name: "Monster Energy", variants: [{ id: "case", supplierId: "s", parentKey: "monster", size: "12 x 500ml", memberOrderableUnit: "case", stockStatus: "available" as const, retailPriceMinor: 2000 }] };
  const local = { ...monster, variants: [{ ...monster.variants[0], size: "500ml", memberOrderableUnit: "each" }] };
  const scitec = { ...monster, brand: "Scitec Nutrition", name: "Monster Pak" };
  assert.equal(durableSupplierRowsToProducts([monster], "org").length, 0);
  assert.equal(durableSupplierRowsToProducts([local], "org").length, 1);
  assert.equal(durableSupplierRowsToProducts([scitec], "org").length, 1);
});

test("only the stale Active Sports Ultra & Sugar Free Monster family is suppressed", () => {
  const stale = { parentKey: "monster-ultra", supplierId: "as", supplierName: "Active Sports Nutrition", memberOrderable: true, brand: "Monster Energy - Ultra & Sugar Free", name: "Monster Ultra", variants: [{ id: "ultra", supplierId: "as", parentKey: "monster-ultra", size: "12 x 500ml cans", memberOrderableUnit: "Case", stockStatus: "available" as const, retailPriceMinor: 2000 }] };
  const localCan = { id: "local-monster-can", organisationId: "org", name: "Monster Ultra White", brand: "Monster Energy", active: true, stockTracked: true, sellPriceMinor: 250, currency: "GBP", createdAt: "", updatedAt: "" } as any;
  const stockedLinkedCan = { ...localCan, id: "stocked-linked-can", brand: "Monster Energy - Ultra & Sugar Free", supplierReference: "supplier_product:legacy-can", variantOptions: { size: "500ml", orderUnit: "each" } };
  const scitec = { ...stale, parentKey: "monster-pak", brand: "Scitec Nutrition", name: "Monster Pak - Mega Vitamin and Mineral Pak", variants: [{ ...stale.variants[0], id: "scitec-monster-pak", size: "40 packs", memberOrderableUnit: "Unit" }] };
  const otherMonsterFamily = { ...stale, parentKey: "monster-aussie", brand: "Monster Energy", name: "Aussie Lemonade Edition", variants: [{ ...stale.variants[0], id: "monster-aussie", size: "12 x 500ml cans" }] };
  assert.equal(durableSupplierRowsToProducts([stale], "org").length, 0);
  assert.equal(durableSupplierRowsToProducts([scitec], "org").length, 1);
  assert.equal(durableSupplierRowsToProducts([otherMonsterFamily], "org").length, 1);
  assert.equal(buildClubShopProductUniverse([], [otherMonsterFamily], "org").length, 0); // Existing case-format restriction remains applied at the shop boundary.
  const universe = buildClubShopProductUniverse([localCan, stockedLinkedCan], [stale], "org");
  assert.deepEqual(universe.map(product => product.id).sort(), ["local-monster-can", "stocked-linked-can"]);
  assert.ok(universe.every(product => product.stockTracked));
});

test("supplier parent imagery becomes commerce media with variant override", () => {
  const rpcRows = supplierRowsToDurableRows([{ parentKey: "p", supplierId: "active", supplierName: "Active Sports", memberOrderable: true, name: "Product", imageReference: "https://img.test/parent.jpg", variants: [{ id: "v", supplierId: "active", parentKey: "p", supplierSku: "AS-PARENT-ONLY", stockStatus: "available", retailPriceMinor: 1000, imageReference: null }] }]);
  const parentFallback = durableSupplierRowsToProducts(rpcRows, "org")[0];
  assert.equal(parentFallback.sku, "AS-PARENT-ONLY");
  assert.equal(parentFallback.media?.url, "https://img.test/parent.jpg");
  const variantRows = supplierRowsToDurableRows([{ ...rpcRows[0], variants: [{ ...rpcRows[0].variants[0], id: "variant-image", supplierSku: "AS-VARIANT", imageReference: "https://img.test/variant.jpg" }] }]);
  assert.equal(durableSupplierRowsToProducts(variantRows, "org")[0].media?.url, "https://img.test/variant.jpg");
});

test("family tiles select an image-bearing sibling and preserve local GSN imagery", async () => {
  const { productImageUrl, productWithImage, sharedProductImage } = await import("../components/club-product-media");
  const base = { organisationId: "org", active: true, stockTracked: false, sellPriceMinor: 1000, currency: "GBP", createdAt: "", updatedAt: "" } as any;
  const noImage = { ...base, id: "first", name: "Supplier variant one" };
  const parentBacked = { ...base, id: "second", name: "Supplier variant two", media: { url: "https://img.test/family-parent.jpg" } };
  assert.equal(sharedProductImage([noImage, parentBacked]), "https://img.test/family-parent.jpg");
  assert.equal(productWithImage([noImage, parentBacked])?.id, "second");
  const gsn = { ...base, id: "gsn", name: "GSN meal", brand: "GSN", media: { url: "https://img.test/gsn-meal.jpg" } };
  assert.equal(productImageUrl(gsn), "https://img.test/gsn-meal.jpg");
  assert.equal(productWithImage([gsn])?.id, "gsn");
  const fs = await import("node:fs/promises");
  const selector = await fs.readFile("components/club-product-family-selector.tsx", "utf8");
  const clubShopPage = await fs.readFile("app/club/shop/page.tsx", "utf8");
  assert.match(selector, /card\.variants\.find\(variant => productImageUrl\(variant\)\)/);
  assert.match(selector, /const image = preview\?\.variantImageReference/);
  assert.match(clubShopPage, /imagePipeline/);
  assert.match(clubShopPage, /canonicalProductsWithImage/);
  assert.match(clubShopPage, /finalUniverseWithImage/);
  assert.match(clubShopPage, /activeSports: \{/);
});

test("supplier parent identity prevents same-name cross-brand family collisions", () => {
  const base = { organisationId: "org", active: true, stockTracked: false, currency: "GBP", sellPriceMinor: 2500, createdAt: "", updatedAt: "" };
  const rows: DurableSupplierParentRow[] = [
    { parentKey: "tbjp|cream of rice", supplierId: "active", supplierName: "Active Sports", memberOrderable: true, brand: "Trained By JP", name: "Cream of Rice", variants: [{ id: "tbjp-v", clubProductId: "tbjp-v", supplierId: "active", parentKey: "tbjp|cream of rice", size: "2kg", flavour: "Chocolate Hazelnut Spread", stockStatus: "available", retailPriceMinor: 2500 }] },
    { parentKey: "conteh|cream of rice", supplierId: "active", supplierName: "Active Sports", memberOrderable: true, brand: "Conteh Sports", name: "Cream of Rice", variants: [{ id: "conteh-v", clubProductId: "conteh-v", supplierId: "active", parentKey: "conteh|cream of rice", size: "2kg", flavour: "Caramel Biscuit", stockStatus: "available", retailPriceMinor: 2500 }] },
  ];
  const local = [{ ...base, id: "tbjp-v", name: "Cream of Rice", brand: "Trained By JP", supplierReference: "supplier_product:tbjp-v", familyId: "active:conteh|cream of rice", media: { url: "https://img.test/tbjp.jpg" }, variantOptions: { size: "2kg", flavour: "Chocolate Hazelnut Spread" } }] as any;
  const products = buildClubShopProductUniverse(local, rows, "org");
  const tbjp = products.find(product => product.id === "tbjp-v");
  const conteh = products.find(product => product.id === "conteh-v");
  assert.equal(tbjp?.familyId, "active:trained by jp:cream of rice");
  assert.equal(conteh?.familyId, "active:conteh sports:cream of rice");
  const cards = groupProductFamilies(products, [], "org", { "tbjp-v": "IN_GYM", "conteh-v": "SUPPLIER_ORDER" });
  assert.equal(cards.length, 2);
  assert.deepEqual(cards.find(card => card.variants.some(product => product.id === "tbjp-v"))?.variants.map(product => product.variantOptions?.flavour), ["Chocolate Hazelnut Spread"]);
  assert.deepEqual(cards.find(card => card.variants.some(product => product.id === "conteh-v"))?.variants.map(product => product.variantOptions?.flavour), ["Caramel Biscuit"]);
});

test("UFIT RTD strength parents share one family while keeping exact variants", () => {
  const parent = (name: string, size: string, variants: string[]) => ({ parentKey: `ufit|${name.toLowerCase()}`, supplierId: "active", supplierName: "Active Sports", memberOrderable: true, brand: "UFIT", name, variants: variants.map((flavour, index) => ({ id: `${name}-${index}`, supplierId: "active", parentKey: `ufit|${name.toLowerCase()}`, size, flavour, memberOrderableUnit: "Case", stockStatus: "available" as const, retailPriceMinor: 1200 })) });
  const products = durableSupplierRowsToProducts([parent("25g Protein Drink RTD", "10 x 330ml", ["Chocolate", "Salted Caramel"]), parent("50g Protein Drink RTD", "8 x 500ml", ["Chocolate", "Vanilla"])], "org");
  const cards = groupProductFamilies(products, [], "org", Object.fromEntries(products.map(product => [product.id, "SUPPLIER_ORDER"])));
  assert.equal(cards.length, 1);
  assert.equal(new Set(cards[0].variants.map(product => `${product.variantOptions?.size}|${product.variantOptions?.flavour}`)).size, 4);
  assert.deepEqual(cards[0].variants.map(product => product.variantOptions?.flavour).sort(), ["Chocolate", "Chocolate", "Salted Caramel", "Vanilla"]);
  assert.equal(cards[0].label, "Protein Drink");
  assert.equal(cards[0].family?.name, "Protein Drink");
});

test("reviewed family image correction migration targets only the three supplied families", async () => {
  const sql = await (await import("node:fs/promises")).readFile("supabase/migrations/2026-11-15-active-sports-reviewed-family-images.sql", "utf8");
  for (const url of [
    "https://www.activesportstrade.co.uk/images/XL/black-mamba-glutamine.jpg",
    "https://www.activesportstrade.co.uk/images/XL/jp-performance-protein-1kg.jpg",
    "https://www.activesportstrade.co.uk/images/XL/conteh-d3-k2.jpg",
  ]) assert.match(sql, new RegExp(url.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  assert.match(sql, /club_supplier_parent_products/);
  assert.match(sql, /club_product_families/);
  assert.match(sql, /club_commerce_products/);
  assert.match(sql, /v_org uuid/);
});

test("supplier parent media fills a linked commerce row without replacing existing media", async () => {
  const { mergeSupplierPresentation } = await import("../lib/club-commerce");
  const base = { id: "v", organisationId: "org", name: "Product", active: true, stockTracked: false, sellPriceMinor: 1000, currency: "GBP", createdAt: "", updatedAt: "" } as any;
  const supplier = { ...base, media: { url: "https://img.test/parent.jpg" }, supplierAvailabilityStatus: "available" };
  assert.equal(mergeSupplierPresentation(base, supplier).media?.url, "https://img.test/parent.jpg");
  assert.equal(mergeSupplierPresentation({ ...base, media: { url: "https://img.test/local.jpg" } }, supplier).media?.url, "https://img.test/local.jpg");
});

test("stock view keeps historical local products by default and exposes never-stocked suppliers to search", async () => {
  const { stockProductsForView } = await import("../components/club-stock-panel");
  const base = (id: string, name: string, supplierReference?: string) => ({ id, organisationId: "org", name, active: true, stockTracked: !supplierReference, supplierReference, sellPriceMinor: 1000, currency: "GBP", createdAt: "", updatedAt: "" } as any);
  const local = base("local", "GSN Meal");
  const supplier = { ...base("supplier", "Active Sports Powder", "supplier_product:supplier"), stockTracked: false, variantOptions: { size: "900g", flavour: "Chocolate" } };
  const balances = [{ organisationId: "org", locationId: "r", productId: local.id, onHand: 0, reserved: 0, availableToSell: 0 }];
  assert.deepEqual(stockProductsForView([local, supplier], balances, "").map(item => item.product.id), ["local"]);
  assert.deepEqual(stockProductsForView([local, supplier], balances, "powder").map(item => item.product.id), ["supplier"]);
  assert.deepEqual(stockProductsForView([local, supplier], balances, "", "catalogue"), []);
  assert.deepEqual(stockProductsForView([local, supplier], balances, "powder", "catalogue").map(item => item.product.id), ["supplier"]);
  const fs = await import("node:fs/promises");
  const panel = await fs.readFile("components/club-stock-panel.tsx", "utf8");
  assert.match(panel, /Stock adjustment location/);
  assert.match(panel, /canAdjust\?<button type="button" className="secondary"/);
});

test("staff supplier RPC payload preserves available supplier-only products", () => {
  const rows = supplierCatalogueOffersToDurableRows([{ id: "offer-1", supplier_id: "active", supplier: "Active Sports", brand: "NXT Nutrition", name: "Beef Protein Isolate", size: "900g", variant: "Chocolate", supplier_availability: "in_stock", sellable: true, discontinued: false, supplier_sku: "NXT-900" }]);
  const products = durableSupplierRowsToProducts(rows, "org");
  assert.equal(products.length, 1);
  assert.equal(products[0].supplierMemberOrderable, true);
  assert.equal(products[0].supplierAvailabilityStatus, "available");
});

test("reception requires explicit supplier availability for zero-stock supplier items", async () => {
  const { supplierOrderable } = await import("../lib/club-member-availability");
  const { filterStaffCheckoutProducts } = await import("../components/club-staff-checkout");
  const product = { id: "abe-pump", organisationId: "org", name: "ABE Pump", active: true, stockTracked: false, supplierReference: "supplier_product:abe-pump", sellPriceMinor: 2500, currency: "GBP", createdAt: "", updatedAt: "" } as any;
  assert.equal(supplierOrderable(product), false);
  assert.equal(supplierOrderable({ ...product, supplierAvailabilityStatus: "available", supplierMemberOrderable: true }), true);
  assert.equal(supplierOrderable({ ...product, supplierAvailabilityStatus: "unavailable", supplierMemberOrderable: true }), false);
  assert.deepEqual(filterStaffCheckoutProducts([product], "ABE Pump"), [product]);
  const source = await (await import("node:fs/promises")).readFile("components/club-staff-checkout.tsx", "utf8");
  assert.match(source, /resolveMemberProductAvailability\(\{ availableLocalQuantity:/);
  assert.match(source, /availableLocalQuantity: local\.get\(product\.id\) \?\? 0/);
});

test("staff Sell excludes only the stale Active Sports Monster family before counts and brand filtering", async () => {
  const { filterStaffCheckoutProducts } = await import("../components/club-staff-checkout");
  const stale = { id: "stale-monster", organisationId: "org", name: "Monster Ultra", brand: "Monster Energy - Ultra & Sugar Free", active: true, stockTracked: false, supplierReference: "supplier_product:stale", supplierAvailabilityStatus: "available", supplierMemberOrderable: true, sellPriceMinor: 300, currency: "GBP", createdAt: "", updatedAt: "" } as any;
  const localCan = { ...stale, id: "local-monster", name: "Monster Ultra White", brand: "Monster Energy", stockTracked: true, supplierReference: undefined };
  const scitecPak = { ...stale, id: "scitec-monster-pak", name: "Monster Pak - Mega Vitamin and Mineral Pak", brand: "Scitec Nutrition" };
  const visible = filterStaffCheckoutProducts([stale, localCan, scitecPak], "");
  assert.deepEqual(visible.map(product => product.id), ["local-monster", "scitec-monster-pak"]);
  assert.ok(!visible.some(product => product.brand === "Monster Energy - Ultra & Sugar Free"));
  const source = await (await import("node:fs/promises")).readFile("components/club-staff-checkout.tsx", "utf8");
  assert.match(source, /catalogueProducts\.filter\(product => isReceptionProductEligible\(product\) && !isStaleActiveSportsMonsterEnergyProduct\(product\)\)/);
});

test("reception exposes POS-channel local, supplier-orderable and service items without inventing stock", async () => {
  const { isReceptionProductEligible, resolveMemberProductAvailability, supplierOrderable } = await import("../lib/club-member-availability");
  const local = { id: "gsn", organisationId: "org", name: "GSN Bar", active: true, stockTracked: true, sellPriceMinor: 300, currency: "GBP", salesChannels: ["pos"], createdAt: "", updatedAt: "" } as any;
  const supplier = { id: "active-available", organisationId: "org", name: "Active Sports Can", active: true, stockTracked: false, supplierReference: "supplier_product:can", supplierAvailabilityStatus: "available", supplierMemberOrderable: true, sellPriceMinor: 350, currency: "GBP", salesChannels: ["pos"], createdAt: "", updatedAt: "" } as any;
  const unavailable = { ...supplier, id: "active-oos", supplierReference: "supplier_product:oos", supplierAvailabilityStatus: "unavailable" };
  const service = { ...local, id: "pt-session", stockTracked: false, isServiceProduct: true };
  const onlineOnly = { ...supplier, id: "online-only", salesChannels: ["online"] };
  assert.equal(isReceptionProductEligible(local), true);
  assert.equal(isReceptionProductEligible(supplier), true);
  assert.equal(isReceptionProductEligible(unavailable), false);
  assert.equal(isReceptionProductEligible(service), true);
  assert.equal(isReceptionProductEligible(onlineOnly), false);
  assert.equal(supplierOrderable(supplier), true);
  assert.equal(resolveMemberProductAvailability({ availableLocalQuantity: 0, supplierOrderable: supplierOrderable(supplier) }), "SUPPLIER_ORDER");
  assert.equal(resolveMemberProductAvailability({ availableLocalQuantity: 0, supplierOrderable: supplierOrderable(unavailable) }), "UNAVAILABLE");
  assert.equal(supplier.stockTracked, false);
  assert.equal(supplier.supplierAvailabilityStatus, "available");
  assert.equal(local.stockTracked, true);
  const fs = await import("node:fs/promises");
  const clubPage = await fs.readFile("app/club/shop/page.tsx", "utf8");
  const checkout = await fs.readFile("components/club-staff-checkout.tsx", "utf8");
  assert.match(clubPage, /if \(staff\) return isReceptionProductEligible\(product\)/);
  assert.match(checkout, /catalogueProducts\.filter\(product => isReceptionProductEligible\(product\) && !isStaleActiveSportsMonsterEnergyProduct\(product\)\)/);
  assert.doesNotMatch(checkout, /supplierAvailabilityStatus:\s*"unavailable"/);
});

test("supplier-available variants survive the final universe without local inventory", () => {
  const rows: DurableSupplierParentRow[] = [{ parentKey: "abe", supplierId: "active", supplierName: "Active Sports", memberOrderable: true, brand: "ABE", name: "Pump", variants: [
    { id: "abe-blue", supplierId: "active", parentKey: "abe", size: "30 servings", flavour: "Blue", stockStatus: "unavailable", retailPriceMinor: 2000 },
    { id: "abe-red", supplierId: "active", parentKey: "abe", size: "30 servings", flavour: "Red", stockStatus: "available", retailPriceMinor: 2000 },
  ] }];
  const products = buildClubShopProductUniverse([], rows, "org");
  assert.equal(products.length, 2);
  const availability = Object.fromEntries(products.map(product => [product.id, supplierOrderable(product) ? "SUPPLIER_ORDER" : "UNAVAILABLE"]));
  const cards = groupProductFamilies(products, [], "org", availability);
  assert.equal(cards.length, 1);
  assert.equal(availability["abe-red"], "SUPPLIER_ORDER");
  assert.equal(availability["abe-blue"], "UNAVAILABLE");
});

test("member and reception share the same sellable product universe", () => {
  const local = Array.from({ length: 19 }, (_, index) => ({ id: `gsn-${index}`, organisationId: "org", name: `GSN ${index}`, active: true, stockTracked: true, sellPriceMinor: 400, currency: "GBP", createdAt: "", updatedAt: "" } as any));
  const supplierRows = supplierCatalogueOffersToDurableRows([{ id: "offer-1", supplier_id: "active", supplier: "Active Sports", brand: "NXT Nutrition", name: "Beef Protein Isolate", size: "900g", variant: "Chocolate", supplier_availability: "available", sellable: true, discontinued: false, supplier_sku: "NXT-900" }]);
  const member = buildClubShopProductUniverse(local, supplierRows, "org");
  const reception = buildClubShopProductUniverse(local, supplierRows, "org");
  assert.deepEqual(reception.map(product => product.id), member.map(product => product.id));
  assert.equal(member.some(product => product.brand === "NXT Nutrition"), true);
  assert.equal(member.length, 20);
});

test("member and reception call the canonical durable member catalogue RPC", async () => {
  const [memberPage, clubPage, migration] = await Promise.all([
    import("node:fs/promises").then(fs => fs.readFile("app/member-hub/shop/page.tsx", "utf8")),
    import("node:fs/promises").then(fs => fs.readFile("app/club/shop/page.tsx", "utf8")),
    import("node:fs/promises").then(fs => fs.readFile("supabase/migrations/2026-09-17-fix-member-supplier-catalogue-staff-auth.sql", "utf8")),
  ]);
  assert.equal((memberPage.match(/club_list_member_supplier_catalogue/g) ?? []).length, 1);
  assert.equal((clubPage.match(/club_list_member_supplier_catalogue/g) ?? []).length, 1);
  assert.match(migration, /returns jsonb/);
  assert.match(migration, /memberOrderable/);
  assert.match(migration, /variants/);
  assert.match(migration, /m\.role in \('member','gym_staff','gym_admin','owner'\)/);
  assert.doesNotMatch(migration, /commerce\.collections_manage/);
  assert.match(clubPage, /durableRows = Array\.isArray\(supplierRows\.data\)/);
  assert.doesNotMatch(clubPage, /club_list_supplier_catalogue/);
});

test("canonical commerce media accepts parent images and ignores empty media during merge", async () => {
  const { mergeSupplierPresentation } = await import("../lib/club-commerce");
  const base = { id: "v", organisationId: "org", name: "Product", active: true, stockTracked: false, sellPriceMinor: 1000, currency: "GBP", createdAt: "", updatedAt: "", media: { url: "" } } as any;
  const supplier = { ...base, media: { url: "https://img.test/parent.jpg" } };
  assert.equal(mergeSupplierPresentation(base, supplier).media?.url, "https://img.test/parent.jpg");
});

test("Active Sports commerce media migration backfills and protects valid media", async () => {
  const fs = await import("node:fs/promises");
  const sql = await fs.readFile("supabase/migrations/2026-09-16-active-sports-commerce-media.sql", "utf8");
  assert.match(sql, /club_sync_supplier_commerce_media/);
  assert.match(sql, /club_sync_parent_commerce_media/);
  assert.match(sql, /coalesce\(cp\.media->>'url',''\) ~\* '\^https\?:\/\/'/);
  assert.match(sql, /coalesce\(nullif\(sp\.variant_image_url, ''\), nullif\(pp\.parent_image_url, ''\)\)/);
});

test("supplier-linked products are stockable on the stock page even at zero balance", async () => {
  const { isStockableCommerceProduct } = await import("../lib/club-commerce");
  const supplier = { id: "supplier", organisationId: "org", name: "Powder", active: true, stockTracked: false, supplierReference: "supplier_product:1", supplierAvailabilityStatus: "available", sellPriceMinor: 2000, currency: "GBP", createdAt: "", updatedAt: "" } as any;
  assert.equal(isStockableCommerceProduct(supplier), true);
  const fs = await import("node:fs/promises");
  assert.match(await fs.readFile("components/club-stock-panel.tsx", "utf8"), /isStockableCommerceProduct\(p\)/);
});

test("Active Sports coverage reports supplier, commerce, family and hidden counts", () => {
  const rows: DurableSupplierParentRow[] = [{ parentKey: "p", supplierId: "s", supplierName: "Active Sports", memberOrderable: true, name: "P", variants: [{ id: "v", supplierId: "s", parentKey: "p", stockStatus: "available" }] }];
  const base = { organisationId: "o", name: "P", active: true, stockTracked: false, currency: "GBP", createdAt: "", updatedAt: "" };
  const result = activeSportsCoverage(rows, [{ ...base, id: "v", supplierReference: "supplier_product:v", supplierAvailabilityStatus: "available", sellPriceMinor: 100 }, { ...base, id: "x", supplierReference: "supplier_product:x", supplierAvailabilityStatus: "unavailable", sellPriceMinor: 0 }, { ...base, id: "d", supplierReference: "supplier_product:d", supplierAvailabilityStatus: "available", sellPriceMinor: 100, active: false }], [{ id: "f", organisationId: "o", name: "P", active: true, sortPosition: 0 }]);
  assert.deepEqual(result, { supplierVariants: 1, commerceProducts: 3, families: 1, visible: 1, hiddenMissingPrice: 1, hiddenUnavailable: 1, hiddenDiscontinued: 1 });
});

test("shop selector uses compact flavour select and keeps missing media sellable", async () => {
  const fs = await import("node:fs/promises");
  const selector = await fs.readFile("components/club-product-family-selector.tsx", "utf8");
  const pricing = await fs.readFile("components/club-products-pricing.tsx", "utf8");
  assert.match(selector, /key === \"flavour\" \? <select className=\"club-family-select-control\"/);
  assert.doesNotMatch(pricing, /label: "Missing image"/);
});

test("member and reception shops retain canonical brand filters without the removed Featured Brands strip", async () => {
  const fs = await import("node:fs/promises");
  const member = await fs.readFile("components/club-shop.tsx", "utf8");
  const reception = await fs.readFile("components/club-staff-checkout.tsx", "utf8");
  assert.doesNotMatch(member, /FEATURED BRANDS|FEATURED_MEMBER_BRANDS|brandWordmark/);
  assert.match(member, /aria-label="Filter products by brand"/);
  assert.match(member, /memberShopBrandOptions\(unfilteredBrandCards\.flatMap/);
  assert.match(reception, /Filter products by brand/);
  assert.match(reception, /memberShopBrandOptions\(products\.map\(product => product\.brand\)\)/);
  assert.match(reception, /canonicalMemberBrandName\(product\.brand\) === canonicalMemberBrandName\(brand\)/);
});

test("catalogue search ignores punctuation and spacing", async () => {
  const { catalogueSearchMatches } = await import("../lib/club-commerce");
  const product = { id: "beef", organisationId: "o", name: "Beef-XP Clear Protein", brand: "Brand", active: true, stockTracked: false, sellPriceMinor: 1000, currency: "GBP", createdAt: "", updatedAt: "" } as any;
  for (const query of ["Beef-XP", "Beef XP", "BeefXP", "beef xp"]) assert.equal(catalogueSearchMatches(product, query), true);
});

test("Beef-XP formats remain separate family cards", async () => {
  const { groupProductFamilies } = await import("../lib/club-product-families");
  const base = { organisationId: "org", familyId: "beef-xp", brand: "Brand", active: true, stockTracked: false, currency: "GBP", sellPriceMinor: 1000, createdAt: "", updatedAt: "" };
  const products = [
    { ...base, id: "rtd", name: "Beef-XP", variantOptions: { size: "12 x 500ml", orderUnit: "case" } },
    { ...base, id: "tub18", name: "Beef-XP", variantOptions: { size: "1.8kg", orderUnit: "tub" } },
    { ...base, id: "sachet", name: "Beef-XP", variantOptions: { size: "30g single serving sachet", orderUnit: "each" } },
    { ...base, id: "tub09", name: "Beef-XP", variantOptions: { size: "900g", orderUnit: "tub" } },
  ] as any;
  const cards = groupProductFamilies(products, [{ id: "beef-xp", organisationId: "org", name: "Beef-XP", active: true, sortPosition: 0 }], "org");
  assert.equal(cards.length, 4);
});

test("GSN standalone commerce products are not collapsed into one family", async () => {
  const { groupProductFamilies } = await import("../lib/club-product-families");
  const base = { organisationId: "org", familyId: "gsn-family", brand: "GSN", active: true, stockTracked: true, currency: "GBP", sellPriceMinor: 400, createdAt: "", updatedAt: "" };
  const cards = groupProductFamilies([{ ...base, id: "one", name: "Katsu" }, { ...base, id: "two", name: "Tikka" }] as any, [{ id: "gsn-family", organisationId: "org", name: "Meals", active: true, sortPosition: 0 }], "org");
  assert.equal(cards.length, 2);
});
