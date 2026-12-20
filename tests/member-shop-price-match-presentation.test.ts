import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const shop = readFileSync("components/club-shop.tsx", "utf8");
const selector = readFileSync("components/club-product-family-selector.tsx", "utf8");
const request = readFileSync("components/club-price-match-request.tsx", "utf8");
const css = readFileSync("app/globals.css", "utf8");

test("price match is a restrained product-detail action below Add to basket", () => {
  const addIndex = selector.indexOf('className="primary full club-family-add"');
  const priceMatchIndex = selector.indexOf("renderAfterAdd?.(resolved, selectedVariant)");
  assert.ok(addIndex >= 0 && priceMatchIndex > addIndex);
  assert.doesNotMatch(shop, /<ClubPriceMatchRequest[^>]*\/>\s*<section aria-label="Find products"/);
  assert.match(request, /Found it cheaper\?/);
  assert.match(request, /member-price-match-secondary/);
  assert.match(request, /selectedProductId\?: string; selectedVariant\?: string/);
});

test("price match inherits current selected product and variant and the sheet remains scrollable on mobile", () => {
  assert.match(selector, /renderAfterAdd\?: \(product: ClubCommerceProduct, variant: string\)/);
  assert.match(shop, /selectedProductId=\{selectedProduct\.id\}/);
  assert.match(selector, /selectedVariant/);
  assert.match(request, /useState\(selectedProductId \?\? ""\)/);
  assert.match(request, /useState\(selectedVariant \?\? ""\)/);
  assert.match(shop, /key=\{`\$\{selectedProduct\.id\}:\$\{selectedVariant\}`\}/);
  assert.match(css, /\.club-family-sheet\{[^}]*max-height:calc\(100dvh - 32px\);overflow:auto/);
  assert.match(css, /\.club-family-detail-content \.member-price-match-secondary>summary[^}]*font-size:12px/);
  assert.match(css, /\.club-family-detail-content \.member-price-match-secondary form\{gap:10px/);
});
