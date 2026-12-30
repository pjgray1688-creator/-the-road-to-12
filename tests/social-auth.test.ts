import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { authProviderCallbackUrl, nativeAuthCallbackUrl } from "../lib/auth-return";
import { authAppDisplayName } from "../lib/auth-app";

test("public member joining uses R12 Member auth branding without changing Club administration branding", () => {
  assert.equal(authAppDisplayName("club", "/join/madhouse"), "R12 Member");
  assert.equal(authAppDisplayName("club", "/member-hub"), "R12 Member");
  assert.equal(authAppDisplayName("club", "/club"), "R12 Club");
});

test("provider callbacks preserve validated app destinations on web and native", () => {
  assert.equal(authProviderCallbackUrl("https://app.r12.live", "training", "/onboarding"), "https://app.r12.live/auth/callback?app=training&next=%2Fonboarding&oauth=1");
  assert.equal(authProviderCallbackUrl("https://app.r12.live", "club", "/join/madhouse-gym?product=standard"), "https://app.r12.live/auth/callback?app=club&next=%2Fjoin%2Fmadhouse-gym%3Fproduct%3Dstandard&oauth=1");
  assert.equal(authProviderCallbackUrl("https://the-road-to-12.vercel.app", "club", "/join/madhouse-gym?product=standard"), "https://the-road-to-12.vercel.app/auth/callback?app=club&next=%2Fjoin%2Fmadhouse-gym%3Fproduct%3Dstandard&oauth=1");
  assert.equal(authProviderCallbackUrl("https://app.r12.live", "club", "//evil.example"), "https://app.r12.live/auth/callback?app=club&next=%2Fclub&oauth=1");
  assert.equal(nativeAuthCallbackUrl("glow", "/glow-zone/buy"), "r12-glowzone://auth/callback?app=glow&next=%2Fglow-zone%2Fbuy&oauth=1");
});

test("shared provider actions are independently gated and use Supabase OAuth without identity linking", () => {
  const source = readFileSync("components/social-auth-buttons.tsx", "utf8");
  assert.match(source, /NEXT_PUBLIC_R12_AUTH_APPLE_ENABLED === "true"/);
  assert.match(source, /NEXT_PUBLIC_R12_AUTH_GOOGLE_ENABLED === "true"/);
  assert.match(source, /signInWithOAuth\(\{/);
  assert.match(source, /skipBrowserRedirect: true/);
  assert.match(source, /nativeAuthCallbackUrl\(app, next\)/);
  assert.doesNotMatch(source, /linkIdentity\(/);
});

test("existing signup, password recovery and callback destination handling remain in place", () => {
  const account = readFileSync("app/account/page.tsx", "utf8");
  const callback = readFileSync("components/auth-callback-client.tsx", "utf8");
  const social = readFileSync("components/social-auth-buttons.tsx", "utf8");
  assert.match(account, /auth\.signUp\(/);
  assert.match(account, /resetPasswordForEmail\(/);
  assert.match(account, /SocialAuthButtons app=\{authApp\} next=\{next\}/);
  assert.match(callback, /const destination = memberLinkReturnTo\(next, membershipLinkState\)/);
  assert.match(callback, /window\.location\.replace\(destination\)/);
  assert.match(callback, /user_metadata/);
  assert.match(callback, /const profileMetadata: Record<string, string>/);
  assert.doesNotMatch(callback, /data:\s*\{\s*\.\.\.metadata/);
  assert.match(callback, /email_confirmed_at/);
  assert.match(social, /authProviderCallbackUrl\(window\.location\.origin, app, next\)/);
});

test("iOS OAuth stays in a system authentication session and returns only a validated auth code to the originating web view", () => {
  const native = readFileSync("ios/Shared/RouteWebScreen.swift", "utf8");
  assert.match(native, /ASWebAuthenticationSession/);
  assert.match(native, /fesbwmpmxeqvkqkhigod\.supabase\.co/);
  assert.match(native, /redirect\.scheme == configuration\.scheme/);
  assert.match(native, /callbackURL\.host == "auth"/);
  assert.match(native, /webCallback\.host = "app\.r12\.live"/);
  assert.match(native, /r12-oauth-cancelled/);
});
