import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import { productImageUrl } from "../lib/club-product-image";
import { ACTIVE_SPORTS_SUPPLIER_ID, activeSportsTradeCommerceProductIds, memberPriceMatchBasketProducts, isMemberPriceMatchEligible } from "../lib/club-price-match-eligibility";
import type { ClubCommerceProduct } from "../lib/club-commerce";

const shop = readFileSync("components/club-shop.tsx", "utf8");
const selector = readFileSync("components/club-product-family-selector.tsx", "utf8");
const memberShop = readFileSync("components/club-member-shop.tsx", "utf8");
const request = readFileSync("components/club-price-match-request.tsx", "utf8");
const action = readFileSync("app/club/shop/actions.ts", "utf8");

function product(overrides: Partial<ClubCommerceProduct> = {}): ClubCommerceProduct {
  return { id: "tee-s", organisationId: "madhouse", name: "Protein tub", sku: "MH-TEE", category: "Supplements", active: true, stockTracked: true, sellPriceMinor: 2500, currency: "GBP", createdAt: "2026-12-01", updatedAt: "2026-12-01", ...overrides };
}

test("transformation uses the approved bundled campaign photo in the Member shop", () => {
  const item = product({ sku: "MH-TRANSFORMATION-10W-2027", media: { url: "https://example.test/old-photo.jpg" } });
  const image = productImageUrl(item);
  assert.equal(image, "/madhouse-shop/madhouse-transformation-10-week.webp");
  assert.equal(existsSync(`public${image}`), true);
  assert.match(selector, /sharedProductImage\(card\.variants\)[\s\S]*?<ClubProductMedia/);
});

test("only eligible goods already in the basket appear in price-match selection", () => {
  const tee = product({ id: "tee", variantOptions: { size: "M" } });
  const hoodie = product({ id: "hoodie", name: "Hoodie", variantOptions: { size: "L" } });
  const pt = product({ id: "pt", sku: "MH-SVC-PT-10", isServiceProduct: true, serviceId: "pt-block" });
  const programme = product({ id: "programme", sku: "MH-TRANSFORMATION-10W-2027", category: "Programmes" });
  const pass = product({ id: "pass", sku: "DAY-PASS", category: "Passes" });
  const membership = product({ id: "membership", sku: "STANDARD-MEMBERSHIP", category: "Memberships" });
  const supplied = { ...tee, activeSportsTradeSupplied: true };
  const notSupplied = { ...hoodie, activeSportsTradeSupplied: false };
  assert.deepEqual(memberPriceMatchBasketProducts([supplied, notSupplied, { ...pt, activeSportsTradeSupplied: true }, { ...programme, activeSportsTradeSupplied: true }, { ...pass, activeSportsTradeSupplied: true }, { ...membership, activeSportsTradeSupplied: true }], { tee: 1, hoodie: 1, pt: 1, programme: 1, pass: 1, membership: 1 }), [supplied]);
  assert.equal(isMemberPriceMatchEligible({ ...supplied, active: false }), false);
  assert.equal(isMemberPriceMatchEligible({ ...supplied, sellPriceMinor: 0 }), false);
  assert.equal(isMemberPriceMatchEligible({ ...supplied, sku: "MH-PASS-1", category: "Apparel" }), false);
  assert.equal(isMemberPriceMatchEligible({ ...supplied, category: "Apparel" }), false);
  assert.deepEqual(activeSportsTradeCommerceProductIds([
    { supplierId: ACTIVE_SPORTS_SUPPLIER_ID, variants: [{ clubProductId: "ast-variant" }, {}] },
    { supplierId: ACTIVE_SPORTS_SUPPLIER_ID, category: "Apparel", variants: [{ clubProductId: "ast-apparel" }] },
    { supplierId: "00000000-0000-0000-0000-000000000001", variants: [{ clubProductId: "other" }] },
  ]), ["ast-variant"]);
});

test("price matching appears once in the basket and not on product cards or detail sheets", () => {
  assert.equal((shop.match(/Found it cheaper\?/g) ?? []).length, 1);
  assert.match(shop, /priceMatchProducts\.length \? <button[\s\S]*?>Found it cheaper\?/);
  assert.doesNotMatch(selector, /Found it cheaper|onPriceMatch/);
  assert.doesNotMatch(memberShop, /Found it cheaper|onPriceMatch/);
  assert.match(shop, /memberPriceMatchBasketProducts\(products\.map\(item => \(\{ \.\.\.item, activeSportsTradeSupplied: activeSportsTradeIds\.has\(item\.id\) \}\)\), basket\)/);
  assert.match(request, /basketProducts\.map\(item => <option/);
  assert.match(request, /Competing product URL/);
  assert.match(request, /Total competing price including delivery/);
  assert.match(request, /Additional information/);
});

test("server price-match submission rechecks exact product eligibility from the organisation catalogue", () => {
  const submit = action.slice(action.indexOf("export async function submitPriceMatchRequestAction"), action.indexOf("export async function decidePriceMatchRequestAction"));
  assert.match(submit, /\.eq\("id", input\.productId\)\.eq\("organisation_id", value\.organisation\.id\)/);
  assert.match(submit, /isMemberPriceMatchEligible/);
  assert.match(submit, /sales_channels.*includes\("online"\)/);
  assert.match(submit, /hasActiveSportsTradeCatalogueLink/);
  assert.match(submit, /variant_options/);
  assert.match(submit, /p_variant: exactVariant \? \{ selected: exactVariant \} : \{\}/);
  assert.doesNotMatch(submit, /input\.variant/);
  assert.match(action, /Only products currently linked to the Active Sports catalogue can be approved/);
  assert.match(action, /ACTIVE_SPORTS_SUPPLIER_ID, isMemberPriceMatchEligible/);
  assert.match(action, /\.eq\("supplier_id", ACTIVE_SPORTS_SUPPLIER_ID\)/);
  assert.doesNotMatch(action, /active sports trade/i);
  assert.match(action, /This offer is no longer eligible for price-match checkout/);
});

test("database RPCs recheck the Active Sports Trade relationship at submit, approval and checkout", () => {
  const migration = readFileSync("supabase/migrations/2027-04-43-active-sports-price-match-eligibility.sql", "utf8");
  assert.match(migration, /join public\.club_supplier_products sp[\s\S]*join public\.club_suppliers s/);
  assert.match(migration, /s\.id='4596a9bf-0ce6-49f1-897e-8f0a6d08630c'::uuid/);
  assert.match(migration, /sp\.supplier_id='4596a9bf-0ce6-49f1-897e-8f0a6d08630c'::uuid/);
  assert.match(migration, /sp\.club_product_id=cp\.id[\s\S]*sp\.active and sp\.sellable and not sp\.discontinued/);
  assert.match(migration, /not in \('apparel','membership'/);
  assert.match(migration, /lower\(btrim\(coalesce\(sp\.category,''\)\)\)<>'apparel'/);
  assert.doesNotMatch(migration, /active sports trade/i);
  assert.equal((migration.match(/club_is_active_sports_trade_price_match_product\(/g) ?? []).length, 5);
  assert.match(migration, /refusing unverified supplier eligibility patch/);
});
