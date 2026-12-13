import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const migration = readFileSync(
  "supabase/migrations/2027-03-24-production-madhouse-joining-stripe-finance.sql",
  "utf8",
);
const existingMemberMigration = readFileSync(
  "supabase/migrations/2027-03-26-production-existing-member-stripe-payment-management.sql",
  "utf8",
);

test("Production joining correction preserves offers and rejects invalid annual retries", () => {
  assert.match(migration, /club_start_membership_joining_optional_home_location/);
  assert.match(migration, /regexp_replace\([\s\S]*club_membership_initial_charges/);
  assert.match(migration, /v_joining_fee:=0; v_fee_configured:=false;/);
  assert.match(migration, /Promotion preservation or saved-term guard failed/i);
  assert.match(migration, /Existing Madhouse annual offer snapshot cannot be changed during retry/);
  assert.match(migration, /Existing Madhouse annual attempt has different saved payment terms/);
  assert.match(migration, /checkout_kind is distinct from 'annual_one_off'/);
  assert.match(migration, /v_checkout='monthly_recurring' then 'card_and_direct_debit'/);
  assert.match(migration, /then case when v_slug='madhouse-gym' then 'stripe' else 'gocardless' end end/);
  assert.match(migration, /terms_accepted_at=coalesce\(terms_accepted_at,now\(\)\)/);
  assert.match(existingMemberMigration, /actor_user_id,action,target_type,target_id,metadata/);
  assert.match(existingMemberMigration, /values\(flow\.organisation_id,flow\.created_by/);
  assert.match(migration, /set search_path=pg_catalog,public/);
});
