import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { GLOW_ZONE_LEGAL_ENTITY, GLOW_ZONE_LOCATION, glowZonePackages } from "../lib/glow-zone";
import { glowZoneOrganisationId } from "../lib/glow-zone-customer-context";
test("GLOW ZONE launch catalogue is Carlton-scoped and priced canonically",()=>{assert.equal(GLOW_ZONE_LOCATION,"Madhouse Gym Carlton");assert.equal(GLOW_ZONE_LEGAL_ENTITY,"MADHOUSE PRODUCTS AND SERVICES LIMITED");assert.deepEqual(glowZonePackages.filter(x=>x.membersOnly).map(x=>[x.minutes,x.priceMinor]),[[30,1000],[60,1800],[100,3000]]);assert.deepEqual(glowZonePackages.filter(x=>!x.membersOnly).map(x=>[x.minutes,x.priceMinor]),[[30,1500],[60,2500],[100,4000]]);});

test("reception fulfilment uses the same canonical Glow Zone pricing and member age reads remain self-scoped", () => {
  const migration = readFileSync("supabase/migrations/2027-01-20-glow-zone-pricing-and-account-read.sql", "utf8");
  for (const value of ["'member-30' then 1000", "'member-60' then 1800", "'standard-30' then 1500", "'standard-60' then 2500", "else 4000"]) assert.match(migration, new RegExp(value));
  assert.match(migration, /grant select on table public\.club_glow_age_verifications to authenticated/);
  assert.match(readFileSync("supabase/migrations/2026-10-13-glow-zone-transactional.sql", "utf8"), /user_id=auth\.uid\(\)/);
});

test("Glow Zone resolves only a valid configured Madhouse tenant and keeps the production default", () => {
  const previous = process.env.R12_GLOW_ZONE_ORGANISATION_ID;
  const previousVercelEnv = process.env.VERCEL_ENV;
  try {
    delete process.env.VERCEL_ENV;
    delete process.env.R12_GLOW_ZONE_ORGANISATION_ID;
    assert.equal(glowZoneOrganisationId(), "fa44592a-1593-4ad3-a621-63a4a4bcbceb");
    process.env.R12_GLOW_ZONE_ORGANISATION_ID = "59a3cef9-13ce-4ce3-b231-8011d3c678d4";
    assert.equal(glowZoneOrganisationId(), "59a3cef9-13ce-4ce3-b231-8011d3c678d4");
    process.env.R12_GLOW_ZONE_ORGANISATION_ID = "not-a-tenant";
    assert.equal(glowZoneOrganisationId(), null);
    process.env.R12_GLOW_ZONE_ORGANISATION_ID = "59a3cef9-13ce-4ce3-b231-8011d3c678d4";
    process.env.VERCEL_ENV = "production";
    assert.equal(glowZoneOrganisationId(), "fa44592a-1593-4ad3-a621-63a4a4bcbceb");
  } finally {
    if (previous === undefined) delete process.env.R12_GLOW_ZONE_ORGANISATION_ID;
    else process.env.R12_GLOW_ZONE_ORGANISATION_ID = previous;
    if (previousVercelEnv === undefined) delete process.env.VERCEL_ENV;
    else process.env.VERCEL_ENV = previousVercelEnv;
  }
});

test("Glow card purchase stays on Products & Services, requires paid signed events, and preserves Carlton service scope", () => {
  const migration = readFileSync("supabase/migrations/2027-03-13-glow-zone-stripe-customer-purchases.sql", "utf8");
  const action = readFileSync("app/glow-zone/actions.ts", "utf8");
  const webhook = readFileSync("app/api/webhooks/stripe/products-services/route.ts", "utf8");
  assert.doesNotMatch(migration, /p_organisation_id\s*<>\s*'fa44592a-1593-4ad3-a621-63a4a4bcbceb'/);
  assert.match(migration, /o\.slug='madhouse-gym' and o\.active/);
  assert.match(migration, /location_name='Carlton' and service_key='sunbeds'/);
  assert.match(migration, /p_status is distinct from 'paid'/);
  assert.match(migration, /p_event_type='payment_intent_failed'[\s\S]*?p\.state<>'pending'/);
  assert.match(migration, /on conflict\(organisation_id,idempotency_key\) do nothing/);
  assert.match(action, /stripeMerchantForCategory\("other_product_or_service"\)/);
  assert.match(action, /club_glow_store_stripe_purchase_session/);
  assert.match(webhook, /club_glow_record_stripe_event/);
  assert.match(webhook, /glow_purchase_id/);
  assert.match(webhook, /payment_intent\.payment_failed/);
  assert.match(webhook, /glowZoneOrganisationId\(\)/);
});
