import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { GET } from "../app/go/join/route";
import { JOIN_SMART_QR_URL, MADHOUSE_JOINING_DESTINATION } from "../lib/app-download-links";
import { accessQrMatrix } from "../lib/qr-code";

test("/go/join directly redirects to the centrally configured joining destination", async () => {
  const response = GET(new Request(JOIN_SMART_QR_URL));
  assert.equal(response.status, 302);
  assert.equal(response.headers.get("location"), MADHOUSE_JOINING_DESTINATION);
  assert.equal(response.headers.get("content-type"), null);
  assert.equal(JOIN_SMART_QR_URL, "https://app.r12.live/go/join");
});

test("joining redirect ignores query parameters and cannot be changed into an open redirect", () => {
  const response = GET(new Request(`${JOIN_SMART_QR_URL}?next=https://attacker.example`));
  assert.equal(response.headers.get("location"), "https://secure.clubmanagercentral.com/acd47283-1392-4c40-8d63-a908ba7d46d3/Joining.mvc");
});

test("the same stable join path points to Madhouse joining only in an opted-in Preview", () => {
  const env = process.env as Record<string, string | undefined>;
  const keys = ["NODE_ENV", "VERCEL_ENV", "MADHOUSE_PUBLIC_JOINING_ENABLED", "NEXT_PUBLIC_SUPABASE_URL"];
  const previous = Object.fromEntries(keys.map(key => [key, env[key]]));
  env.NODE_ENV = "production";
  env.VERCEL_ENV = "preview";
  env.MADHOUSE_PUBLIC_JOINING_ENABLED = "true";
  env.NEXT_PUBLIC_SUPABASE_URL = "https://cpfmddinellyohjcyefu.supabase.co";
  try {
    const response = GET(new Request("https://madhouse-preview.vercel.app/go/join?next=https://attacker.example"));
    assert.equal(response.headers.get("location"), "https://madhouse-preview.vercel.app/join/madhouse-gym");
    assert.equal(JOIN_SMART_QR_URL, "https://app.r12.live/go/join");
  } finally {
    for (const key of keys) {
      if (previous[key] === undefined) delete env[key];
      else env[key] = previous[key] as string;
    }
  }
});

test("Production join destination is available only when the environment and explicit feature gate are valid", () => {
  const env = process.env as Record<string, string | undefined>;
  const keys = ["NODE_ENV", "VERCEL_ENV", "MADHOUSE_PUBLIC_JOINING_ENABLED", "NEXT_PUBLIC_SUPABASE_URL"];
  const previous = Object.fromEntries(keys.map(key => [key, env[key]]));
  env.NODE_ENV = "production";
  env.VERCEL_ENV = "production";
  env.MADHOUSE_PUBLIC_JOINING_ENABLED = "true";
  env.NEXT_PUBLIC_SUPABASE_URL = "https://r12-production.supabase.co";
  try {
    const response = GET(new Request("https://app.r12.live/go/join"));
    assert.equal(response.status, 302);
    assert.equal(response.headers.get("location"), "https://app.r12.live/join/madhouse-gym");
    env.MADHOUSE_PUBLIC_JOINING_ENABLED = "false";
    const gated = GET(new Request("https://app.r12.live/go/join"));
    assert.equal(gated.headers.get("location"), MADHOUSE_JOINING_DESTINATION);
    env.MADHOUSE_PUBLIC_JOINING_ENABLED = "true";
    env.NEXT_PUBLIC_SUPABASE_URL = "https://cpfmddinellyohjcyefu.supabase.co";
    assert.equal(GET(new Request("https://app.r12.live/go/join")).status, 503);
  } finally {
    for (const key of keys) {
      if (previous[key] === undefined) delete env[key];
      else env[key] = previous[key] as string;
    }
  }
});

test("join QR SVG and PNG encode only the permanent R12 join URL", () => {
  assert.equal(accessQrMatrix(JOIN_SMART_QR_URL).length, 33);
  assert.deepEqual(accessQrMatrix(JOIN_SMART_QR_URL), accessQrMatrix("https://app.r12.live/go/join"));
  const svg = readFileSync("public/app-download-qr/join.svg", "utf8");
  const png = readFileSync("public/app-download-qr/join.png");
  assert.match(svg, /<svg[^>]+width="984" height="984"/);
  assert.equal(png.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
  assert.equal(png.readUInt32BE(16), 984);
  assert.equal(png.readUInt32BE(20), 984);
  assert.ok(!svg.includes("clubmanagercentral") && !svg.includes("apps.apple.com") && !svg.includes("play.google.com"));
});
