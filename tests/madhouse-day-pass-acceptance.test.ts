import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const migration = readFileSync("supabase/migrations/2026-12-15-production-madhouse-day-pass-acceptance.sql", "utf8");
const action = readFileSync("app/club/join/actions.ts", "utf8");
const page = readFileSync("app/join/[clubSlug]/page.tsx", "utf8");

test("Day Pass acceptance window is isolated from invitations and public joining", () => {
  assert.match(migration, /club_madhouse_day_pass_acceptance_window/);
  assert.match(migration, /recipient_email text not null default 'testing3@r12\.live'/);
  assert.match(migration, /enabled boolean not null default false/);
  assert.match(migration, /revoke all on public\.club_madhouse_day_pass_acceptance_window from public,anon,authenticated/);
  assert.match(migration, /General Madhouse joining must remain disabled/);
  assert.match(migration, /club_reject_day_pass_test_invitation/);
  assert.match(migration, /testing3@r12\.live/);
  assert.doesNotMatch(migration, /insert into public\.club_madhouse_acceptance_recipients[\s\S]*testing3@r12\.live/);
});

test("Database permits only an authenticated exact £5 one-day GBP Madhouse product", () => {
  assert.match(migration, /email_confirmed_at is not null[\s\S]*testing3@r12\.live/);
  assert.match(migration, /p\.price_minor=500 and p\.currency='GBP' and p\.duration_days=1 and p\.billing<>'recurring'/);
  assert.match(migration, /o\.active and \(o\.member_joinable or public\.club_madhouse_day_pass_acceptance_allowed/);
  assert.match(migration, /v_acceptance_test boolean:=false/);
  assert.match(migration, /acceptance_test=acceptance_test or v_acceptance_test/);
});

test("Verified Stripe fulfilment records the Day Pass but cannot grant physical access or collections", () => {
  assert.match(migration, /club_activate_verified_stripe_join/);
  assert.match(migration, /upfront_payment_state=''confirmed''/);
  assert.match(migration, /p\.price_minor=500 and p\.currency='GBP'/);
  assert.match(migration, /club_madhouse_day_pass_acceptance_window[\s\S]*j\.upfront_payment_state=''confirmed''/);
  assert.match(migration, /club_guard_madhouse_acceptance_access_credential/);
  assert.match(migration, /before insert or update of organisation_id,customer_id,credential_type,permanent,status/);
  assert.match(migration, /cannot receive non-acceptance entitlements/);
  assert.match(migration, /not coalesce\(r\.stripe_initial_charge_reversed,false\)/);
  assert.match(migration, /r\.stripe_subscription_id is null/);
  assert.match(action, /context\.checkout_kind !== "day_pass"/);
  assert.match(action, /Direct Debit and recurring collection are disabled during Day Pass acceptance/);
  assert.match(page, /product\.priceMinor === 500 && product\.durationDays === 1/);
});
