import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { AkuvoxOfflineAuthorizationCache } from "../gateway/akuvox-a02/offline-cache";
import { createAkuvoxA02Handler } from "../gateway/akuvox-a02/gateway";

const deviceId = "akuvox-device-01";
const r12DeviceId = "00000000-0000-4000-8000-000000000001";
const secret = "device-secret-".repeat(4);
const fingerprint = (pin: string) => createHash("sha256").update(`${deviceId}:${pin}`).digest("hex");

test("offline authorizations persist encrypted fingerprints for at most 24 hours and obey Europe/London schedule", () => {
  const dir = mkdtempSync(join(tmpdir(), "r12-akuvox-cache-"));
  const path = join(dir, "cache.enc");
  try {
    const now = Date.parse("2026-12-27T11:00:00Z");
    const cache = new AkuvoxOfflineAuthorizationCache(path, r12DeviceId, secret, () => now);
    assert.equal(cache.remember(fingerprint("123456"), { validFrom: null, validUntil: null, timezone: "Europe/London", weekdays: [1,2,3,4,5,6,7], opensAt: "10:00", closesAt: "23:00" }, now), true);
    const encrypted = readFileSync(path, "utf8");
    assert.equal(encrypted.includes("123456"), false);
    const restored = new AkuvoxOfflineAuthorizationCache(path, r12DeviceId, secret, () => now + 60_000);
    assert.equal(restored.authorize(fingerprint("123456"), now + 60_000), true);
    assert.equal(restored.authorize(fingerprint("123456"), now + 13 * 60 * 60 * 60_000), false);
    assert.equal(restored.authorize(fingerprint("123456"), now - 1), false, "clock rollback fails closed");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("cached PIN is used only for network/server failure and a known denial revokes its cached entry", async () => {
  const dir = mkdtempSync(join(tmpdir(), "r12-akuvox-fallback-"));
  try {
    const now = Date.parse("2026-12-27T11:00:00Z");
    const cache = new AkuvoxOfflineAuthorizationCache(join(dir, "cache.enc"), r12DeviceId, secret, () => now);
    cache.remember(fingerprint("123456"), { validFrom: null, validUntil: null, timezone: null, weekdays: null, opensAt: null, closesAt: null }, now);
    const handler = createAkuvoxA02Handler({ akuvoxHardwareDeviceId: deviceId, r12DeviceId, r12DeviceSecret: secret, basicUsername: "gateway-user", basicPassword: "g".repeat(32), allowedIps: new Set(["127.0.0.1"]), offlineCache: cache, now: () => now + 20_000, fetcher: async () => { throw new Error("offline"); } });
    const url = new URL("https://gateway.local/akuvox/a02/pin?pin=123456&deviceId=akuvox-device-01&time=now");
    const result = await handler({ method: "GET", url, authorization: `Basic ${Buffer.from(`gateway-user:${"g".repeat(32)}`).toString("base64")}`, remoteAddress: "127.0.0.1" });
    assert.equal(JSON.parse(result.body).isvalid, true);
    cache.forget(fingerprint("123456"));
    assert.equal(cache.authorize(fingerprint("123456"), now + 21_000), false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
