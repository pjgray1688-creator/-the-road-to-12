import { test } from "node:test";
import assert from "node:assert/strict";
import type { ClubCommerceProduct } from "../lib/club-commerce";
import { memberAvailabilityLabel } from "../lib/club-member-availability";
import { groupProductFamilies } from "../lib/club-product-families";
import {
  authoritativeMadhouseProgrammeOffer,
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
  category: "Programmes",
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
    available: true, product_id: productId, price_minor: 32500,
  });
  assert.deepEqual(available, { productId, priceMinor: 32500 });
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

test("programme is searchable and visible in Programmes without inventing stock", () => {
  const state = madhouseProgrammeMemberAvailability(product, MADHOUSE_PAYPAL_ORGANISATION_ID, productId);
  assert.equal(state, "PROGRAMME");
  assert.equal(memberAvailabilityLabel(state!), "Available to enrol");
  assert.equal(madhouseProgrammeMemberAvailability(product, "other-org", productId), null);
  assert.equal(madhouseProgrammeMemberAvailability({ ...product, sku: "OTHER" }, MADHOUSE_PAYPAL_ORGANISATION_ID, productId), null);

  const inProgrammes = filterMemberShopProducts([product], { category: "Programmes", brand: "", query: "transformation" });
  assert.deepEqual(inProgrammes.map(item => item.id), [productId]);
  const cards = groupProductFamilies(inProgrammes, [], MADHOUSE_PAYPAL_ORGANISATION_ID, { [productId]: state! });
  assert.equal(cards.length, 1);
  assert.equal(cards[0].variants[0].stockTracked, false);
  assert.deepEqual(sortMemberShopProducts([product], { [productId]: { programmeAvailable: true } }).map(item => item.id), [productId]);
});
