import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const source = fs.readFileSync("app/account/page.tsx", "utf8");

test("account presents consumer sections without backend or recovery jargon", () => {
  assert.match(source, /PROFILE/); assert.doesNotMatch(source, /Training preferences/); assert.match(source, /CONNECTIONS/); assert.match(source, /SUPPORT/);
  const visibleSurface = source.slice(source.indexOf("return <main className={`legal-page account-page"));
  assert.doesNotMatch(visibleSurface, /canonical|rehydrate|reconcile|payload|migration|server workout|local workout/i);
  assert.doesNotMatch(source, /setMessage\(result\.error\.message\)/);
  assert.doesNotMatch(source, /account\.id/);
});

test("account exposes reversible training setup without exposing programme administration", () => {
  assert.match(source, /href="\/onboarding"/); assert.doesNotMatch(source, /href="\/training"/); assert.doesNotMatch(source, /label="Progress"/); assert.match(source, /auth\.signOut/);
});

test("WHOOP status remains a concise consumer state", () => {
  assert.match(source, /Connected/); assert.match(source, /Not connected/); assert.match(source, /integrations\/whoop\/status/);
  assert.doesNotMatch(source, /access_token|refresh_token|webhook|raw API/i);
});

test("WHOOP disconnect control invokes the server disconnect action", () => {
  assert.match(source, /onClick=\{\(\) => void disconnectWhoop\(\)\}/);
  assert.doesNotMatch(source, /onClick=\{\(\) => void disconnectWhoop\}/);
});
