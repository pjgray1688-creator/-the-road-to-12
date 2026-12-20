import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";

const releaseManifest = readFileSync("supabase/deployment/2026-12-14-madhouse-final-production-migration-sequence.md", "utf8");
const preflight = readFileSync("supabase/deployment/2026-12-14-madhouse-final-production-preflight.sql", "utf8");
const postflight = readFileSync("supabase/deployment/2026-12-14-madhouse-final-production-postflight.sql", "utf8");
const registration = readFileSync("supabase/deployment/2026-12-14-madhouse-final-production-ledger-registration.sql", "utf8");

const migrations = [
  "2026-12-20-madhouse-class-booking-launch-gate.sql",
];

test("Production release applies only the class gate and never replays successful acceptance migrations", () => {
  const manifestOrder = migrations.map(name => releaseManifest.indexOf(name));
  assert.ok(manifestOrder.every(index => index >= 0));
  assert.deepEqual([...manifestOrder].sort((a, b) => a - b), manifestOrder);
  for (const name of migrations) {
    const path = `supabase/migrations/${name}`;
    const sql = readFileSync(path, "utf8");
    const checksum = createHash("sha256").update(sql).digest("hex");
    assert.match(releaseManifest, new RegExp(`${name.replaceAll(".", "\\.")}.*${checksum}`));
    assert.ok(preflight.includes(`'${path}','${checksum}'`), `${name} preflight checksum`);
    assert.ok(registration.includes(`'${path}','${checksum}'`), `${name} registration checksum`);
  }
  assert.match(preflight, /NOT_REGISTERED_APPLY_ONLY_AFTER_REVIEW/);
  assert.match(preflight, /CHECKSUM_CONFLICT_STOP/);
  for (const baseline of [
    "2026-12-03-gocardless-finance-reporting-dates.sql",
    "2027-03-04-stripe-financial-history-deduplication-safety.sql",
    "2026-12-15-madhouse-finance-membership-cash-history.sql",
  ]) {
    assert.ok(preflight.includes(baseline), `${baseline} is checked in the Production baseline`);
    assert.ok(registration.includes(baseline), `${baseline} is checked before delta registration`);
    assert.ok(!migrations.includes(baseline), `${baseline} is never part of the apply delta`);
  }
  for (const [name, checksum] of [
    ["2026-12-17-madhouse-active-sports-exception-acknowledgement.sql", "28f787941f5d1bc091092fe64d1e9cba90e905a12a7464183e2408b769019595"],
    ["2026-12-18-production-madhouse-day-pass-acceptance.sql", "2cfa04e9abc9e9fc261c058dec2b5c1c714553056ec55e13df4f6f4356726ca4"],
  ]) {
    const path = `supabase/migrations/${name}`;
    assert.match(releaseManifest, new RegExp(`${name.replaceAll(".", "\\.")}.*${checksum}`));
    assert.ok(preflight.includes(`'${path}','${checksum}','APPLIED_VERIFY'`));
    assert.ok(registration.includes(`'${path}','${checksum}'`));
    assert.ok(!migrations.includes(name), `${name} is never replayed`);
  }
  assert.match(releaseManifest, /three Madhouse acceptance migrations/);
  assert.match(releaseManifest, /Only the class-booking launch gate is a new apply step/);
  assert.match(releaseManifest, /Historical Finance migrations remain baseline dependencies and are not replayed/);
  assert.match(postflight, /acceptance gate remains closed/);
  const dayPassSql = readFileSync("supabase/migrations/2026-12-18-production-madhouse-day-pass-acceptance.sql", "utf8");
  const customerClassification = dayPassSql.indexOf("set acceptance_test=true where id=r.customer_id");
  const holderInsert = dayPassSql.indexOf("insert into public.club_membership_holders(id,membership_id,organisation_id,user_id)");
  const membershipClassification = dayPassSql.indexOf("set acceptance_test=true where id=m.id");
  const entitlementInsert = dayPassSql.indexOf("insert into public.club_entitlement_grants");
  assert.ok(customerClassification >= 0 && customerClassification < holderInsert, "synthetic customer is classified before holder/access triggers");
  assert.ok(holderInsert < membershipClassification && membershipClassification < entitlementInsert, "membership is classified after holder requirement and before entitlements");
  assert.match(dayPassSql, /Unexpected customer creation statement \(% matches\); no patch made/);
  assert.match(dayPassSql, /Unexpected agreement wrapper tenant gate \(% matches\); no patch made/);
  assert.match(registration, /A joining or invitation gate is unexpectedly open/);
  assert.match(registration, /Never replay old bodies/i);
  assert.match(postflight, /preserved GoCardless charge-date correction/);
  assert.match(postflight, /preserved Stripe duplicate-recognition correction/);
  assert.match(postflight, /preserved cash-history correction/);
  assert.match(postflight, /Day Pass synthetic classification order/);
  assert.match(postflight, /synthetic holder\/grant projection credential guard/);
  assert.match(dayPassSql, /Access projections no longer call the protected credential helper/);
  assert.match(dayPassSql, /Synthetic access helper behavior or restricted permissions are not installed/);
  assert.match(dayPassSql, /club_ensure_person_access_credentials_acceptance_base/);
  assert.match(dayPassSql, /synthetic_acceptance_test/);
  assert.doesNotMatch(dayPassSql, /Synthetic access projection no longer skips permanent credential issuance/);
  assert.match(registration, /club_guard_madhouse_acceptance_access_credential/);
  const activation = dayPassSql.slice(dayPassSql.indexOf("do $patch_activation$"), dayPassSql.indexOf("$patch_activation$;"));
  assert.ok(activation.indexOf("set acceptance_test=true where id=r.customer_id") < activation.indexOf("insert into public.club_membership_holders"));
  assert.ok(activation.indexOf("insert into public.club_membership_holders") < activation.indexOf("set acceptance_test=true where id=m.id"));
  assert.ok(activation.indexOf("set acceptance_test=true where id=m.id") < activation.indexOf("insert into public.club_entitlement_grants"));
  assert.match(activation, /Unexpected Stripe join holder insert \(% matches\); no patch made/);
  const classGateSql = readFileSync("supabase/migrations/2026-12-20-madhouse-class-booking-launch-gate.sql", "utf8");
  const classGateHash = createHash("sha256").update(classGateSql).digest("hex");
  assert.equal(classGateHash, "c58dcbe04a78284565c228135103231d57daeddc55e5da71a55cbea3d19e34cc");
  assert.ok(preflight.includes(`'supabase/migrations/2026-12-20-madhouse-class-booking-launch-gate.sql','${classGateHash}','DELTA_CANDIDATE'`));
  assert.ok(registration.includes(`'supabase/migrations/2026-12-20-madhouse-class-booking-launch-gate.sql','${classGateHash}'`));
  assert.match(postflight, /Madhouse customer class bookings closed/);
  assert.match(postflight, /class booking control is private/);
  assert.match(postflight, /class booking insert trigger guard/);
});

test("final new-member joining retains the approved OTP/password requirements and health screening", () => {
  const page = readFileSync("components/madhouse-public-join.tsx", "utf8");
  const route = readFileSync("app/join/[clubSlug]/page.tsx", "utf8");
  assert.match(page, /validateAuthPassword/);
  assert.match(page, /AUTH_PASSWORD_MIN_LENGTH/);
  assert.match(page, /api\/public\/madhouse\/join\/otp/);
  assert.match(page, /verifyOtp/);
  assert.match(page, /onPaste=/);
  assert.match(page, /screeningAnswers: answers/);
  assert.match(page, /explicitHealthDataConsent/);
  assert.match(route, /screening=\{screening\}/);
});
