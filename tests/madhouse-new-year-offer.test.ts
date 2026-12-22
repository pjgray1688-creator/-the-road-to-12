import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { MADHOUSE_NEW_YEAR_PROMOTION, isGoodieBagCompletionEligible, isMembershipPromotionActive } from "../lib/madhouse-new-year-offer";

const migration = readFileSync("supabase/migrations/2026-12-22-madhouse-2027-new-year-offer.sql", "utf8");
const registration = readFileSync("supabase/migrations/2026-12-22-madhouse-2027-new-year-offer-registration.sql", "utf8");

test("London offer and goodie bag boundaries are inclusive at start and exclusive at end", () => {
  const start = Date.parse(MADHOUSE_NEW_YEAR_PROMOTION.startsAt);
  const end = Date.parse(MADHOUSE_NEW_YEAR_PROMOTION.endsAt);
  const giftEnd = Date.parse(MADHOUSE_NEW_YEAR_PROMOTION.goodieBagUntil);
  assert.equal(isMembershipPromotionActive(start - 1, MADHOUSE_NEW_YEAR_PROMOTION.startsAt, MADHOUSE_NEW_YEAR_PROMOTION.endsAt), false);
  assert.equal(isMembershipPromotionActive(start, MADHOUSE_NEW_YEAR_PROMOTION.startsAt, MADHOUSE_NEW_YEAR_PROMOTION.endsAt), true);
  assert.equal(isMembershipPromotionActive(end - 1, MADHOUSE_NEW_YEAR_PROMOTION.startsAt, MADHOUSE_NEW_YEAR_PROMOTION.endsAt), true);
  assert.equal(isMembershipPromotionActive(end, MADHOUSE_NEW_YEAR_PROMOTION.startsAt, MADHOUSE_NEW_YEAR_PROMOTION.endsAt), false);
  assert.equal(isGoodieBagCompletionEligible(giftEnd - 1, MADHOUSE_NEW_YEAR_PROMOTION.goodieBagUntil), true);
  assert.equal(isGoodieBagCompletionEligible(giftEnd, MADHOUSE_NEW_YEAR_PROMOTION.goodieBagUntil), false);
});

test("registration keeps catalogue prices and configures only three approved monthly products", () => {
  assert.match(registration, /'Standard Monthly' and price_minor=2700/);
  assert.match(registration, /'Concession Monthly' and price_minor=2200/);
  assert.match(registration, /'Couples Membership' and price_minor=4500/);
  assert.match(registration, /then 2999 else 1499/);
  assert.doesNotMatch(registration, /update public\.club_products/i);
  for (const excluded of ["Off Peak", "Day Pass", "Week Pass", "Yearly", "Family"]) assert.doesNotMatch(registration, new RegExp(excluded, "i"));
});

test("database pricing is scheduled, scoped, recurring-safe and records one goodie claim per person", () => {
  assert.match(migration, /statement_timestamp\(\) >= x\.starts_at and statement_timestamp\(\) < x\.ends_at/);
  assert.match(migration, /new\.joining_fee_minor:=0/);
  assert.match(migration, /new\.first_period_minor:=promo\.first_period_minor/);
  assert.match(migration, /new\.recurring_amount_minor:=case when p\.billing='recurring' then p\.price_minor/);
  assert.match(migration, /club_record_stripe_membership_event/);
  assert.ok(migration.includes("r.recurring_amount_minor,p.currency,''monthly''"));
  assert.match(migration, /new\.completed_at < promo\.goodie_bag_until/);
  assert.match(migration, /unique\(organisation_id,campaign_key,user_id\)/);
  assert.match(migration, /like '%couple%' then 2 else 1/);
  assert.ok(migration.includes("club_capability_allowed(p_organisation_id,auth.uid(),'memberships.manage')"));
});

test("Stripe webhook migration accepts the verified Production billing-arrangement definition", () => {
  const guard = migration.slice(migration.lastIndexOf("club_record_stripe_membership_event"));
  assert.ok(guard.includes("r.first_period_minor,p.currency,''monthly''"));
  assert.ok(guard.includes("r.recurring_amount_minor,p.currency,''monthly''"));
  assert.ok(guard.includes("a.provider_subscription_reference,a.amount_minor,a.currency,''monthly''"));
  assert.match(guard, /if patched=definition then[\s\S]*position\([\s\S]*provider_subscription_reference,a\.amount_minor,a\.currency[\s\S]*\)=0[\s\S]*raise exception 'Expected Stripe recurring schedule seed was not found'[\s\S]*else[\s\S]*execute patched/);
});

