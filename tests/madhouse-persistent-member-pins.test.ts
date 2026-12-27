import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { verifyAkuvoxCloudRequest } from "../lib/akuvox-cloud-verification";

const migration = new URL("../supabase/migrations/2027-04-14-madhouse-persistent-member-pins.sql", import.meta.url);

test("Akuvox device verification forwards a member PIN without requiring a member login", async () => {
  const id = "00000000-0000-4000-8000-000000000001";
  const secret = "device-secret-that-is-long-enough-123456789";
  let verifiedPin: string | undefined;
  const result = await verifyAkuvoxCloudRequest({
    deviceId: id,
    url: new URL(`https://app.r12.live/api/club/access/akuvox/${id}?pin=084219`),
    authorization: `Basic ${Buffer.from(`${id}:${secret}`).toString("base64")}`,
    now: Date.parse("2026-12-27T12:00:00Z"),
  }, async args => {
    verifiedPin = args.p_credential;
    // The device credential RPC has no member auth user ID parameter.
    assert.deepEqual(Object.keys(args).sort(), ["p_credential", "p_credential_type", "p_device_id", "p_nonce", "p_presented_at", "p_secret"].sort());
    return { data: { allowed: true, decision: "allow", unlockPermitted: true }, error: null };
  });
  assert.equal(verifiedPin, "084219");
  assert.equal(JSON.parse(result.body).isvalid, true);
});

test("Akuvox denies a PIN when live membership eligibility denies access", async () => {
  const id = "00000000-0000-4000-8000-000000000001";
  const secret = "device-secret-that-is-long-enough-123456789";
  const result = await verifyAkuvoxCloudRequest({
    deviceId: id,
    url: new URL(`https://app.r12.live/api/club/access/akuvox/${id}?pin=084219`),
    authorization: `Basic ${Buffer.from(`${id}:${secret}`).toString("base64")}`,
    now: Date.parse("2026-12-27T12:00:00Z"),
  }, async () => ({ data: { allowed: false, decision: "deny", unlockPermitted: false }, error: null }));
  assert.equal(JSON.parse(result.body).isvalid, false);
});

test("migration keeps PINs customer-owned, unique and access-gated while backfilling current holders", async () => {
  const sql = await readFile(migration, "utf8");
  assert.match(sql, /club_access_one_permanent_type_uq/);
  assert.doesNotMatch(sql, /create unique index/i);
  assert.match(sql, /pg_get_functiondef\('public\.club_ensure_person_access_credentials_acceptance_base/);
  assert.match(sql, /p_organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid/);
  assert.match(sql, /execute definition/);
  assert.match(sql, /club_reveal_existing_member_access_credentials/);
  assert.match(sql, /h\.customer_id=c\.id/);
  assert.match(sql, /c\.acceptance_test is not true/);
  assert.match(sql, /club_refresh_customer_access_projection\(p_organisation_id,p_customer_id\)/);
  assert.match(sql, /credential_type='pin' and permanent and status='active'/);
  assert.match(sql, /refusing to replace it/);
  assert.match(sql, /club_ensure_person_access_credentials_acceptance_base/);
  assert.match(sql, /if not verified then/);
  assert.match(sql, /qrToken.*pinCredentialId/);
  assert.match(sql, /Eligible Madhouse holder did not receive a valid PIN/);
});
