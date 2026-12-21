import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";

const read = (path: string) => readFileSync(path, "utf8");

test("OAuth PKCE code exchange completes through the same-origin server cookie boundary", () => {
  const route = read("app/api/auth/oauth/exchange/route.ts");
  const callback = read("components/auth-callback-client.tsx");
  assert.match(route, /origin !== request\.nextUrl\.origin/);
  assert.match(route, /sec-fetch-site.*cross-site/);
  assert.match(route, /serverSupabase\(\)/);
  assert.match(route, /exchangeCodeForSession\(code/);
  assert.match(route, /client\.auth\.getUser\(\)/);
  assert.match(route, /Cache-Control.*private, no-store/);
  assert.match(callback, /fetch\("\/api\/auth\/oauth\/exchange"/);
  assert.match(callback, /credentials: "same-origin"/);
  assert.match(callback, /result\.user\.id/);
  assert.match(callback, /window\.location\.replace\(destination\)/);
  assert.match(callback, /autoLinkVerifiedMadhouseMember/);
});

test("email verification continues using its one-time client exchange and OAuth errors do not become signed-in state", () => {
  const callback = read("components/auth-callback-client.tsx");
  assert.match(callback, /if \(!oauth\)[\s\S]*exchangeAuthCodeSession/);
  assert.match(callback, /!result\.ok \|\| !result\.user\?\.email_confirmed_at/);
  assert.match(callback, /current\.user\.id !== result\.user\.id/);
});

test("homepage distinguishes a session read error from a confirmed signed-out session", () => {
  const home = read("components/authenticated-home.tsx");
  const proxy = read("proxy.ts");
  assert.match(home, /if \(error\).*setState\("error"\)/);
  assert.match(home, /event === "INITIAL_SESSION" && !session\) return/);
  assert.match(home, /finish\(data\.session\?\.user\.id \?\? null\)/);
  assert.match(proxy, /matcher: \["\/"/);
  assert.match(proxy, /const shouldRefreshAuthSession = pathname === "\/" \|\| needsVerifiedIdentity/);
  assert.match(proxy, /cookiesToSet\.forEach\(\(\{ name, value, options \}\) => response\.cookies\.set\(name, value, options\)\)/);
});

test("membership lookup authentication failures render recovery state instead of redirecting to sign-in", () => {
  const page = read("app/member-hub/page.tsx");
  assert.match(page, /if \(!user && authError\) return <MemberHub data=\{\[\]\} loadIssue=\{classifyLoadFailure\(authError\)\}\/>/);
  assert.doesNotMatch(page, /if \(!user && authError && classifyLoadFailure\(authError\) !== "unavailable"\)/);
});

test("native OAuth callback returns only the code to the same app origin, and Android remains in the TWA browser profile", () => {
  const ios = read("ios/Shared/RouteWebScreen.swift");
  assert.match(ios, /callbackURL\.host == "auth"/);
  assert.match(ios, /webCallback\.host = "app\.r12\.live"/);
  assert.match(ios, /self\.state\.webView\?\.load\(URLRequest\(url: callbackURL\)\)/);
  const android = read("android/apps/r12/twa-manifest.json");
  assert.match(android, /"host":"app\.r12\.live"/);
  assert.match(android, /"fallbackType":"customtabs"/);
});
