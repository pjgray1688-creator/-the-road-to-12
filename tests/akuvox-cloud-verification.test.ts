import test from "node:test";
import assert from "node:assert/strict";
import { verifyAkuvoxCloudRequest } from "../lib/akuvox-cloud-verification";

const deviceId = "00000000-0000-4000-8000-000000000001";
const secret = "s".repeat(48);
const input = (pin = "123456", username = deviceId) => ({ deviceId, url: new URL(`https://app.r12.live/api/club/access/akuvox/${deviceId}?pin=${pin}`), authorization: `Basic ${Buffer.from(`${username}:${secret}`).toString("base64")}`, now: Date.parse("2026-12-27T12:00:00Z") });

test("cloud Akuvox route authenticates a registered device and only grants explicit door unlock decisions", async () => {
  let rpcCalls = 0;
  const allow = await verifyAkuvoxCloudRequest(input(), async args => { rpcCalls++; assert.equal(args.p_device_id, deviceId); assert.equal(args.p_credential, "123456"); return { data: { allowed: true, decision: "allow", unlockPermitted: true }, error: null }; });
  assert.equal(JSON.parse(allow.body).isvalid, true);
  assert.equal(allow.headers["Cache-Control"], "no-store, no-cache, max-age=0");
  const denied = await verifyAkuvoxCloudRequest(input(), async () => ({ data: { allowed: true, decision: "allow", unlockPermitted: false }, error: null }));
  assert.equal(JSON.parse(denied.body).isvalid, false);
  const bad = await verifyAkuvoxCloudRequest(input("123456", "another-device"), async () => { rpcCalls++; return { data: null, error: null }; });
  assert.equal(JSON.parse(bad.body).isvalid, false);
  assert.equal(rpcCalls, 1);
});

test("malformed and repeated credential query parameters fail closed without a database call", async () => {
  let calls = 0;
  const result = await verifyAkuvoxCloudRequest({ ...input("12345"), url: new URL(`https://app.r12.live/x?pin=123456&pin=654321`) }, async () => { calls++; return { data: null, error: null }; });
  assert.equal(JSON.parse(result.body).isvalid, false);
  assert.equal(calls, 0);
});
