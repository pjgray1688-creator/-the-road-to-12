import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const route = readFileSync("app/api/public/madhouse/join/otp/route.ts", "utf8");
const migration = readFileSync("supabase/migrations/2027-03-28-madhouse-join-otp-rate-limit.sql", "utf8");
const optionalHomeMigration = readFileSync("supabase/migrations/2027-03-29-madhouse-public-join-optional-home-gym.sql", "utf8");

test("custom Madhouse OTP sending fails closed without trusted IP and server HMAC secret", () => {
  assert.match(route, /R12_MADHOUSE_JOIN_OTP_RATE_LIMIT_SECRET/);
  assert.match(route, /Buffer\.byteLength\(throttleSecret, "utf8"\) < 32/);
  assert.match(route, /request\.headers\.get\("x-real-ip"\)/);
  assert.match(route, /!clientIp \|\| clientIp\.length > 128/);
  assert.match(route, /if \(Buffer\.byteLength\(throttleSecret, "utf8"\) < 32 \|\| !clientIp[\s\S]*?\}, 503\)/);
});

test("OTP email generation is throttled by hashed email and IP before any provider request", () => {
  const limiter = route.indexOf('admin.rpc("club_consume_madhouse_join_otp_rate_limit"');
  const generateLink = route.indexOf("admin.auth.admin.generateLink");
  assert.ok(limiter >= 0 && generateLink > limiter);
  assert.match(route, /createHmac\("sha256", throttleSecret\)/);
  assert.match(route, /if \(!allowed\) return json\([\s\S]*?, 429\)/);
  assert.match(migration, /email_count>=3 or ip_count>=10/);
  assert.match(migration, /where scope='email' and key_digest=p_email_digest and created_at>now\(\)-interval '1 hour'\)\s*>=10/);
});

test("OTP throttle records are private and the atomic RPC is service-role-only", () => {
  assert.match(migration, /enable row level security/);
  assert.match(migration, /revoke all on public\.club_madhouse_join_otp_rate_events from public,anon,authenticated/);
  assert.match(migration, /auth\.role\(\) is distinct from 'service_role'/);
  assert.match(migration, /pg_advisory_xact_lock/);
  assert.match(migration, /grant execute on function public\.club_consume_madhouse_join_otp_rate_limit\(text,text\) to service_role/);
});

test("public Madhouse registration permits no home-gym preference and validates one when supplied", () => {
  const action = readFileSync("app/club/join/actions.ts", "utf8");
  const component = readFileSync("components/madhouse-public-join.tsx", "utf8");
  assert.match(component, /Home gym \(optional\)/);
  assert.match(component, /<option value="">No preference<\/option>/);
  assert.doesNotMatch(component, /<select name="locationId" defaultValue="" required/);
  assert.match(component, /Madhouse Franchise Limited \(company number 17383077\)/);
  assert.match(component, /registered office: Madhouse Gym, Greasbrough Street, Rotherham, South Yorkshire, England, S60 1RF/);
  assert.match(component, /agreementBlocks\(membershipTerms\.content\)/);
  assert.match(action, /p_home_location_id: input\.locationId \|\| null/);
  assert.match(action, /club_start_madhouse_public_joining_optional_home_location/);
  assert.match(optionalHomeMigration, /if p_home_location_id is not null and not exists/);
  assert.doesNotMatch(optionalHomeMigration, /if p_home_location_id is null then raise/);
  assert.match(optionalHomeMigration, /club_start_membership_joining_optional_home_location\(/);
});

test("Madhouse public joining is hidden unless its explicit environment gate is valid", () => {
  const page = readFileSync("app/join/[clubSlug]/page.tsx", "utf8");
  const gate = page.indexOf('if (slug === "madhouse-gym" && !madhousePublicJoiningEnabled()) return <AppShell');
  const membershipLoad = page.indexOf('supabase.rpc("club_list_joinable_memberships"');
  assert.ok(gate > 0 && gate < membershipLoad);
  assert.match(page, /if \(org\.slug === "madhouse-gym" && madhousePublicJoiningEnabled\(\)\)/);
});
