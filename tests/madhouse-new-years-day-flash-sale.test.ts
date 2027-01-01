import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  MADHOUSE_FLASH_SALE_END,
  MADHOUSE_FLASH_SALE_START,
  MADHOUSE_FLASH_SALE_VERSION,
  isMadhouseFlashSaleLive,
  isMadhouseFlashSaleProduct,
  madhouseFlashSaleMinimumTotalMinor,
  madhouseFlashSaleCheckoutExpiry,
} from "../lib/madhouse-new-year-flash-sale";

const migration = readFileSync("supabase/migrations/2027-04-54-madhouse-new-years-day-flash-sale.sql", "utf8");
const join = readFileSync("components/madhouse-public-join.tsx", "utf8");

test("flash sale uses the exclusive Europe/London New Year's Day window", () => {
  assert.equal(new Date(MADHOUSE_FLASH_SALE_START).toISOString(), "2027-01-01T00:00:00.000Z");
  assert.equal(new Date(MADHOUSE_FLASH_SALE_END).toISOString(), "2027-01-02T00:00:00.000Z");
  assert.equal(isMadhouseFlashSaleLive(MADHOUSE_FLASH_SALE_START - 1), false);
  assert.equal(isMadhouseFlashSaleLive(MADHOUSE_FLASH_SALE_START), true);
  assert.equal(isMadhouseFlashSaleLive(MADHOUSE_FLASH_SALE_END - 1), true);
  assert.equal(isMadhouseFlashSaleLive(MADHOUSE_FLASH_SALE_END), false);
});

test("only the four current monthly products are eligible and the minimum contract total is exact", () => {
  assert.equal(isMadhouseFlashSaleProduct("Standard Monthly"), true);
  assert.equal(isMadhouseFlashSaleProduct("Concession Monthly"), true);
  assert.equal(isMadhouseFlashSaleProduct("Off Peak"), true);
  assert.equal(isMadhouseFlashSaleProduct("Off-Peak Monthly"), true);
  assert.equal(isMadhouseFlashSaleProduct("Couples Membership"), true);
  for (const name of ["Family Membership", "Day Pass", "Week Pass", "Yearly Membership", "Golden Ticket Founding Membership"]) {
    assert.equal(isMadhouseFlashSaleProduct(name), false);
  }
  assert.deepEqual([2700, 2200, 1499, 4500].map(madhouseFlashSaleMinimumTotalMinor), [29800, 24300, 16589, 49600]);
});

test("public joining requires acceptance and persists 12-month offer terms server-side", () => {
  assert.match(join, /name="flashSaleTerms"/);
  assert.match(join, /flashSaleAccepted: form\.get\("flashSaleTerms"\) === "on"/);
  assert.match(join, /12-month minimum membership commitment/);
  assert.match(migration, /club_accept_madhouse_new_year_flash_sale_terms/);
  assert.match(migration, /p_terms_version is distinct from 'madhouse-new-years-day-2027-12-month-v1'/);
  assert.match(migration, /madhouse_offer_minimum_months=12/);
  assert.match(migration, /madhouse_offer_minimum_total_minor=total/);
  assert.match(migration, /madhouse_offer_commitment_ends_at=started\+interval '12 months'/);
  assert.match(migration, /statement_timestamp\(\)>=starts_at and statement_timestamp\(\)<ends_at/);
  assert.match(migration, /r\.stripe_customer_id,r\.stripe_subscription_id,r\.recurring_amount_minor,p\.currency,''monthly'',v_next/);
  assert.match(migration, /r\.stripe_subscription_id,r\.recurring_amount_minor,p\.currency,''monthly'',v_next,v_period/);
  assert.match(migration, /'2027-01-01 00:00:00 Europe\/London'::timestamptz,true,now\(\)/);
  assert.match(migration, /madhouse_offer_expires_at/);
});

test("Stripe checkout remains bounded by the London sale deadline", () => {
  const endsAt = "2027-01-02T00:00:00.000Z";
  const end = Date.parse(endsAt);
  assert.equal(madhouseFlashSaleCheckoutExpiry(end - 24 * 60 * 60 * 1000, endsAt), Math.floor(end / 1000));
  assert.equal(madhouseFlashSaleCheckoutExpiry(end - 30 * 60 * 1000, endsAt), Math.floor(end / 1000));
  assert.throws(() => madhouseFlashSaleCheckoutExpiry(end - 29 * 60 * 1000, endsAt), /no longer available/);
  assert.throws(() => madhouseFlashSaleCheckoutExpiry(end, endsAt), /no longer available/);
  const stripe = readFileSync("lib/stripe-join-provider.ts", "utf8");
  assert.match(stripe, /body\.set\("expires_at", String\(input\.expiresAt\)\)/);
  assert.match(stripe, /\/checkout\/sessions\/\$\{encodeURIComponent\(id\)\}\/expire/);
  const action = readFileSync("app/club/join/actions.ts", "utf8");
  assert.match(action, /madhouse_offer_campaign_key === "2027-new-years-day-flash"/);
  assert.match(action, /existing\.expires_at! > deadlineEpoch/);
});

