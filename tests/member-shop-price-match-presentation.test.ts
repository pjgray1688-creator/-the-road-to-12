import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const shop = readFileSync("components/club-shop.tsx", "utf8");
const selector = readFileSync("components/club-product-family-selector.tsx", "utf8");
const css = readFileSync("app/globals.css", "utf8");

test("Member Shop product details put Add to basket before the restrained price-match action", () => {
  const addIndex = selector.indexOf('className="primary full club-family-add"');
  const priceMatchIndex = selector.indexOf('className="secondary club-family-price-match"');
  assert.ok(addIndex >= 0 && priceMatchIndex > addIndex);
  assert.match(selector, /onPriceMatch\(resolved, picked\.variants\)/);
  assert.match(shop, /onPriceMatch=\{!demoMode && organisationId === MADHOUSE_SYSTEM_ADMIN_ORGANISATION_ID/);
});

test("Member Shop price-match action retains product/variant prefill and mobile scrolling", () => {
  assert.match(shop, /setPriceMatchPrefill\(\{ product, variants: variants\?\.filter/);
  assert.match(css, /\.club-family-sheet\{[^}]*max-height:calc\(100dvh - 32px\);overflow:auto/);
  assert.match(css, /\.club-family-detail-content\{gap:8px;padding:0 0 2px\}/);
  assert.match(css, /\.club-family-price-match\{min-height:32px;padding:5px 10px;margin:0;font-size:12px/);
  assert.doesNotMatch(css, /\.member-price-match-secondary/);
});

test("Club staff shop and Madhouse public website do not receive the Member Shop price-match callback", () => {
  assert.equal((shop.match(/onPriceMatch=/g) ?? []).length, 1);
  assert.match(shop, /<ClubMemberShop[\s\S]*?onPriceMatch=\{!demoMode && organisationId === MADHOUSE_SYSTEM_ADMIN_ORGANISATION_ID/);
  assert.doesNotMatch(shop, /madhousegym\.online/);
});
