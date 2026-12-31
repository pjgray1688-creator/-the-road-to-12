import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import type { ClubCommerceProduct } from "../lib/club-commerce";
import { memberAvailabilityLabel } from "../lib/club-member-availability";
import { groupProductFamilies } from "../lib/club-product-families";
import {
  authoritativeMadhouseProgrammeOffer,
  isMadhousePtPackageProduct,
  isMadhouseTransformationProduct,
  isMemberShopServiceProduct,
  madhouseProgrammeOfferPresentation,
  madhouseProgrammeMemberAvailability,
  MADHOUSE_PAYPAL_ORGANISATION_ID,
} from "../lib/madhouse-paypal-basket";
import { filterMemberShopProducts, sortMemberShopProducts } from "../lib/club-product-taxonomy";

const productId = "1428d3d5-c222-41ea-a13c-97091e227018";
const product: ClubCommerceProduct = {
  id: productId,
  organisationId: MADHOUSE_PAYPAL_ORGANISATION_ID,
  sku: "MH-TRANSFORMATION-10W-2027",
  name: "Madhouse 10 Week Transformation Programme",
  category: "Services",
  description: "Ten week programme",
  active: true,
  salesChannels: ["online"],
  stockTracked: false,
  sellPriceMinor: 32500,
  currency: "GBP",
  createdAt: "2026-12-01T00:00:00Z",
  updatedAt: "2026-12-01T00:00:00Z",
};

test("only an available authoritative Madhouse intake enables the non-stock programme", () => {
  const available = authoritativeMadhouseProgrammeOffer(MADHOUSE_PAYPAL_ORGANISATION_ID, {
    available: true, product_id: productId, price_minor: 32500, early_bird_price_minor: 32500, regular_price_minor: 40000, early_bird_through: "2027-01-10",
  });
  assert.deepEqual(available, { productId, priceMinor: 32500, earlyBirdPriceMinor: 32500, regularPriceMinor: 40000, earlyBirdThrough: "2027-01-10" });
  assert.equal(authoritativeMadhouseProgrammeOffer(MADHOUSE_PAYPAL_ORGANISATION_ID, {
    available: false, product_id: productId, price_minor: 32500,
  }), null);
  assert.equal(authoritativeMadhouseProgrammeOffer("other-org", {
    available: true, product_id: productId, price_minor: 32500,
  }), null);
  assert.equal(authoritativeMadhouseProgrammeOffer(MADHOUSE_PAYPAL_ORGANISATION_ID, {
    available: true, product_id: productId, price_minor: 0,
  }), null);
});

test("authoritative London offer data presents early bird savings and drops the offer after its server price changes", () => {
  const early = authoritativeMadhouseProgrammeOffer(MADHOUSE_PAYPAL_ORGANISATION_ID, {
    available: true, product_id: productId, price_minor: 32500, early_bird_price_minor: 32500, regular_price_minor: 40000, early_bird_through: "2027-01-10",
  });
  assert.deepEqual(madhouseProgrammeOfferPresentation(early ?? undefined), { earlyBird: true, through: "10 January 2027", regularPriceMinor: 40000, savingMinor: 7500 });
  const regular = authoritativeMadhouseProgrammeOffer(MADHOUSE_PAYPAL_ORGANISATION_ID, {
    available: true, product_id: productId, price_minor: 40000, early_bird_price_minor: 32500, regular_price_minor: 40000, early_bird_through: "2027-01-10",
  });
  assert.deepEqual(madhouseProgrammeOfferPresentation(regular ?? undefined), { earlyBird: false, through: "10 January 2027", regularPriceMinor: 40000, savingMinor: 7500 });
  assert.equal(madhouseProgrammeOfferPresentation(undefined), null);
});

test("programme is searchable and visible in Services without inventing stock", async () => {
  const state = madhouseProgrammeMemberAvailability(product, MADHOUSE_PAYPAL_ORGANISATION_ID, productId);
  assert.equal(state, "PROGRAMME");
  assert.equal(memberAvailabilityLabel(state!), "Available to enrol");
  assert.equal(madhouseProgrammeMemberAvailability(product, "other-org", productId), null);
  assert.equal(madhouseProgrammeMemberAvailability({ ...product, sku: "OTHER" }, MADHOUSE_PAYPAL_ORGANISATION_ID, productId), null);

  const inServices = filterMemberShopProducts([product], { category: "Services", brand: "", query: "transformation" });
  assert.deepEqual(inServices.map(item => item.id), [productId]);
  const cards = groupProductFamilies(inServices, [], MADHOUSE_PAYPAL_ORGANISATION_ID, { [productId]: state! });
  assert.equal(cards.length, 1);
  assert.equal(cards[0].variants[0].stockTracked, false);
  assert.deepEqual(sortMemberShopProducts([product], { [productId]: { programmeAvailable: true } }).map(item => item.id), [productId]);
  const shopPage = await readFile(new URL("../app/member-hub/shop/page.tsx", import.meta.url), "utf8");
  assert.match(shopPage, /category: "Services"/);
  assert.match(shopPage, /initialCategory=\{params\?\.category === "Programmes" \|\| params\?\.category === "Services" \? "Services" : "All"\}/);
});

test("service presentation and basket controls keep physical collection rules separate", async () => {
  const pt = { ...product, sku: "MH-SVC-PT-10", isServiceProduct: true };
  assert.equal(isMadhouseTransformationProduct(product), true);
  assert.equal(isMemberShopServiceProduct(product), true);
  assert.equal(isMadhousePtPackageProduct(pt), true);
  assert.equal(isMemberShopServiceProduct({ sku: "SHIRT", isServiceProduct: false }), false);
  const [selector, shop] = await Promise.all([
    readFile(new URL("../components/club-product-family-selector.tsx", import.meta.url), "utf8"),
    readFile(new URL("../components/club-shop.tsx", import.meta.url), "utf8"),
  ]);
  assert.match(selector, /detailIsService \? <p className="club-family-fulfilment">/);
  assert.match(selector, /!detailIsService && resolved && resolvedLocations\.length > 1/);
  assert.match(selector, /detailIsTransformation \? "Enrol now"/);
  assert.match(selector, /"Purchase package"/);
  assert.match(shop, /physicalLines\.length \? <>/);
  assert.match(shop, /stockTracked: !isMemberShopServiceProduct\(item\) && memberLineState\(item\) === "IN_GYM"/);
  assert.match(shop, /disabled=\{isMadhouseTransformationProduct\(item\)\}/);
  assert.match(shop, /madhouseProgrammeOfferPresentation\(madhouseProgrammeOffer\)\?\.earlyBird/);
  assert.match(shop, /isMemberShopServiceProduct\(scannedProduct\) \?/);
});
