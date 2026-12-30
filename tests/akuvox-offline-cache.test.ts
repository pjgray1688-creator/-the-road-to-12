import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AkuvoxOfflineAuthorizationCache } from "../gateway/akuvox-a02/offline-cache";
import { createAkuvoxA02Handler } from "../gateway/akuvox-a02/gateway";

const deviceId = "existing-rotherham-device";
const secret = "test-only-secret-not-a-production-credential";
const fingerprint = "a".repeat(64);
const policy = { validFrom: "2026-12-28T00:00:00.000Z", validUntil: "2027-01-03T00:00:00.000Z", timezone: "Europe/London", weekdays: [1,2,3,4,5,6,7], opensAt: "06:00", closesAt: "23:00" };

test("offline authorization is encrypted, schedule-bound, and expires within 24 hours", () => {
  const directory = mkdtempSync(join(tmpdir(), "r12-door-cache-"));
  const path = join(directory, "cache.json");
  const issued = Date.parse("2026-12-28T12:00:00.000Z");
  try {
    const cache = new AkuvoxOfflineAuthorizationCache(path, deviceId, secret, () => issued);
    assert.equal(cache.remember(fingerprint, policy, issued), true);
    assert.equal(cache.authorize(fingerprint, Date.parse("2026-12-28T21:30:00.000Z")), true);
    assert.equal(cache.authorize(fingerprint, Date.parse("2026-12-28T23:30:00.000Z")), false);
    assert.equal(cache.authorize(fingerprint, issued + 24 * 60 * 60 * 1000), false);
    assert.equal(readFileSync(path, "utf8").includes(fingerprint), false);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test("cache rejects missing policy and a rolled-back clock", () => {
  const directory = mkdtempSync(join(tmpdir(), "r12-door-cache-"));
  try {
    const cache = new AkuvoxOfflineAuthorizationCache(join(directory, "cache.json"), deviceId, secret);
    assert.equal(cache.remember(fingerprint, { ...policy, timezone: null, weekdays: null, opensAt: null, closesAt: null }, Date.parse("2026-12-28T12:00:00Z")), true);
    assert.equal(cache.authorize(fingerprint, Date.parse("2026-12-28T11:59:59Z")), false);
    cache.forget(fingerprint);
    assert.equal(cache.authorize(fingerprint, Date.parse("2026-12-28T12:00:01Z")), false);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test("encrypted backup snapshot recovers the last synced grants when the primary cache is damaged", () => {
  const directory = mkdtempSync(join(tmpdir(), "r12-door-cache-"));
  const path = join(directory, "cache.json");
  const issued = Date.parse("2026-12-28T12:00:00.000Z");
  try {
    const cache = new AkuvoxOfflineAuthorizationCache(path, deviceId, secret, () => issued);
    assert.equal(cache.remember(fingerprint, policy, issued), true);
    assert.equal(existsSync(`${path}.bak`), true);
    assert.equal(readFileSync(`${path}.bak`, "utf8").includes(fingerprint), false);
    writeFileSync(path, "damaged snapshot");
    const recovered = new AkuvoxOfflineAuthorizationCache(path, deviceId, secret, () => issued + 60_000);
    assert.equal(recovered.authorize(fingerprint, issued + 60_000), true);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test("gateway refreshes an online allow then uses only that bounded grant during an upstream outage", async () => {
  const directory = mkdtempSync(join(tmpdir(), "r12-door-gateway-"));
  const issued = Date.parse("2026-12-28T12:00:00.000Z");
  let now = issued;
  let online = true;
  try {
    const cache = new AkuvoxOfflineAuthorizationCache(join(directory, "cache.json"), deviceId, secret, () => now);
    const handler = createAkuvoxA02Handler({
      akuvoxHardwareDeviceId: "hardware-a02-test",
      r12DeviceId: deviceId,
      r12DeviceSecret: secret,
      basicUsername: "gateway-user-123",
      basicPassword: "test-gateway-password-0123456789",
      allowedIps: new Set(["192.168.1.161"]),
      now: () => now,
      offlineCache: cache,
      fetcher: async () => {
        if (!online) throw new Error("test network unavailable");
        return new Response(JSON.stringify({
          allowed: true,
          decision: "allow",
          unlockPermitted: true,
          offlineAuthorization: policy,
        }), { status: 200, headers: { "content-type": "application/json" } });
      },
    });
    const request = () => handler({
      method: "GET",
      url: new URL("https://gateway.invalid/akuvox/a02/pin?pin=123456&deviceId=hardware-a02-test&time=test"),
      authorization: `Basic ${Buffer.from("gateway-user-123:test-gateway-password-0123456789").toString("base64")}`,
      remoteAddress: "192.168.1.161",
    });
    assert.match((await request()).body, /"isvalid":true/);
    online = false;
    now += 11_000;
    assert.match((await request()).body, /"isvalid":true/);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});
