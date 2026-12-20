import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { authAccountHref, resolveAuthApp, returnToForApp } from "../lib/auth-app";
import { authCallbackUrl, authDestination, authVerificationHref } from "../lib/auth-return";

test("auth context is derived from a validated product destination", () => {
  assert.equal(resolveAuthApp({ app: "training", next: "/glow-zone/buy" }), "glow");
  assert.equal(resolveAuthApp({ app: "club", next: "/coach" }), "coach");
  assert.equal(resolveAuthApp({ app: "glow" }), "glow");
  assert.equal(resolveAuthApp({ app: "invalid" }), "training");
  assert.equal(returnToForApp("glow", "/club", true), "/glow-zone");
});

test("callback and account links preserve app and safe internal continuation", () => {
  assert.equal(authCallbackUrl("https://app.r12.live", "/glow-zone/buy", "glow"), "https://app.r12.live/auth/callback?app=glow&next=%2Fglow-zone%2Fbuy");
  assert.equal(authDestination({ app: "coach", next: "https://evil.test" }, true).next, "/coach");
  assert.equal(authAccountHref("club", "signIn", "/club/reception"), "/account?app=club&mode=signIn&next=%2Fclub%2Freception");
  assert.equal(authVerificationHref("coach", "/coach/diary", "peter+test@example.com"), "/account/verify?app=coach&next=%2Fcoach%2Fdiary&email=peter%2Btest%40example.com");
});

test("normal account creation leads directly to the six-digit OTP screen and preserves the app destination", () => {
  const welcome = readFileSync("components/authenticated-home.tsx", "utf8");
  const nativeConfig = readFileSync("ios/Shared/AppConfiguration.swift", "utf8");
  const nativeShell = readFileSync("ios/Shared/RouteWebScreen.swift", "utf8");
  const route = readFileSync("app/auth/verify/route.ts", "utf8");
  const confirmationPage = readFileSync("app/auth/confirm/page.tsx", "utf8");
  const account = readFileSync("app/account/page.tsx", "utf8");
  const verify = readFileSync("components/verify-account-client.tsx", "utf8");
  const authBrand = readFileSync("components/auth-brand.tsx", "utf8");
  const legalCss = readFileSync("app/legal.css", "utf8");
  const template = readFileSync("docs/supabase/supabase-confirm-signup.html", "utf8");
  const deploymentInstructions = readFileSync("docs/supabase/multi-app-auth-release.md", "utf8");
  assert.match(route, /verifyOtp/);
  assert.match(route, /export async function POST/);
  assert.doesNotMatch(route, /export async function GET/);
  assert.match(route, /allowedTypes/);
  assert.match(confirmationPage, /action="\/auth\/verify" method="post"/);
  assert.match(welcome, /href="\/account\?mode=signUp"/);
  assert.match(account, /auth\.signUp\(/);
  assert.match(account, /window\.location\.replace\(authVerificationHref\(context\.app, context\.next, email\)\)/);
  assert.match(account, /result\.data\.session && result\.data\.user\?\.email_confirmed_at/);
  assert.match(nativeConfig, /path: "\/account\?app=training"/);
  assert.match(nativeShell, /"\/account\/verify"/);
  assert.match(account, /PasswordRequirements password=\{password\}/);
  assert.match(account, /validateAuthPassword\(password\)/);
  assert.match(verify, /verifyOtp\(\{ email, token: code, type: "signup" \}\)/);
  assert.match(verify, /auth\.resend\(\{ type: "signup"/);
  assert.match(verify, /RESEND_COOLDOWN_SECONDS/);
  assert.match(verify, /Change email address/);
  assert.match(verify, /autoComplete="one-time-code"/);
  assert.match(verify, /onPaste=/);
  assert.match(verify, /pattern="\[0-9\]\{6\}"/);
  assert.match(verify, /Verify your email address/);
  assert.doesNotMatch(verify, /Check your email|R12 TRAINING/);
  assert.match(verify, /<AuthBrand app=\{app\} logoOnly \/>/);
  assert.doesNotMatch(verify, /authApps\[app\]\.eyebrow/);
  assert.match(authBrand, /logoOnly \|\| app === "club" \? null : <span>\{brand\.name\}<\/span>/);
  assert.match(legalCss, /\.verification-page \.auth-product-brand\{justify-content:center/);
  assert.match(legalCss, /\.auth-product-page\.verification-page :is\(\.primary,\.secondary\)\{display:flex;align-items:center;justify-content:center/);
  assert.match(template, /src="https:\/\/app\.r12\.live\/r12-app-assets\/icon-192\.png"/);
  assert.match(template, /Verify your email address/);
  assert.match(template, /verify your R12 account/i);
  assert.doesNotMatch(template, /R12 Club|Glow Zone|R12 Coach|R12 Training/);
  assert.match(template, /\{\{ \.Token \}\}/);
  assert.doesNotMatch(template, /TokenHash|ConfirmationURL|auth\/confirm/);
  assert.doesNotMatch(template, /R12 × Madhouse/i);
  assert.match(deploymentInstructions, /Your R12 verification code/);
  assert.match(deploymentInstructions, /lowercase \+ uppercase \+ numbers \+ symbols/);
  assert.match(account, /verification === "expired"/);
});

test("all account-creating password workflows share the stronger password policy", () => {
  const passwordPolicy = readFileSync("lib/auth-password-policy.ts", "utf8");
  const resetPage = readFileSync("components/reset-password-client.tsx", "utf8");
  const accountPage = readFileSync("app/account/page.tsx", "utf8");
  const activationPage = readFileSync("components/member-activation-claim.tsx", "utf8");
  const activationAction = readFileSync("app/club/members/activation/actions.ts", "utf8");
  const publicJoin = readFileSync("components/madhouse-public-join.tsx", "utf8");
  const publicJoinRoute = readFileSync("app/api/public/madhouse/join/otp/route.ts", "utf8");
  assert.match(passwordPolicy, /AUTH_PASSWORD_MIN_LENGTH = 12/);
  assert.match(passwordPolicy, /missing_lowercase/);
  assert.match(passwordPolicy, /missing_uppercase/);
  assert.match(passwordPolicy, /missing_digit/);
  assert.match(passwordPolicy, /missing_special/);
  assert.match(resetPage, /PasswordRequirements password=\{password\}/);
  assert.match(accountPage, /PasswordRequirements password=\{password\}/);
  assert.doesNotMatch(activationPage, /PasswordRequirements/);
  assert.doesNotMatch(activationAction, /auth\.admin\.generateLink|verifyOtp\(/);
  assert.match(publicJoin, /validateAuthPassword\(fields\.password/);
  assert.match(publicJoinRoute, /validateAuthPassword\(password\)/);
  assert.match(publicJoinRoute, /\^\\d\{6\}\$/);
});

test("Glow Zone setup preserves records and grants no membership or credit", () => {
  const action = readFileSync("app/glow-zone/actions.ts", "utf8");
  const setup = readFileSync("components/glow-zone-account-setup.tsx", "utf8");
  const migration = readFileSync("supabase/migrations/2027-01-21-glow-customer-self-registration.sql", "utf8");
  const runner = readFileSync("scripts/apply-madhouse-schema.sh", "utf8");
  assert.match(migration, /email_confirmed_at/);
  assert.match(migration, /lower\(btrim\(email\)\)=v_email/);
  assert.match(migration, /user_id=v_user_id/);
  assert.match(migration, /glow\.customer_(self_linked|created)/);
  assert.doesNotMatch(migration, /insert into public\.(club_members|club_memberships|club_entitlement_grants|club_service_credit)/i);
  assert.match(migration, /from public,anon,authenticated/);
  assert.match(runner, /2027-01-21-glow-customer-self-registration\.sql/);
  assert.match(action, /resolveGlowZoneCustomerContext/);
  assert.match(action, /user\?\.email_confirmed_at/);
  assert.ok(action.indexOf('context.state === "ready"') < action.indexOf('client.rpc("club_glow_ensure_customer_secure"'));
  assert.doesNotMatch(action, /ensureGlowZoneCustomerAction\(organisationId/);
  assert.match(setup, /useEffect/);
  assert.match(setup, /ensureGlowZoneCustomerAction\(\)/);
  assert.match(setup, /window\.location\.replace\("\/glow-zone"\)/);
  assert.match(setup, />Try again</);
  assert.doesNotMatch(setup, /Set up Glow Zone|Finish setting up Glow Zone/);
});

test("Glow native navigation is route scoped and restores each selected tab", () => {
  const configuration = readFileSync("ios/Shared/AppConfiguration.swift", "utf8");
  const nativeShell = readFileSync("ios/Shared/NativeAppShell.swift", "utf8");
  const shell = readFileSync("ios/Shared/RouteWebScreen.swift", "utf8");
  assert.match(configuration, /func allowsEmbeddedNavigation/);
  assert.match(configuration, /sharedAuthPaths/);
  assert.match(configuration, /scheme == "r12-glowzone"/);
  const glowConfiguration = configuration.slice(configuration.indexOf("static let glowZone"));
  assert.doesNotMatch(glowConfiguration, /scope: \{ _ in true \}/);
  assert.match(nativeShell, /activationByDestination/);
  assert.match(nativeShell, /selectDestination/);
  assert.match(shell, /configuration\.embeddedNavigationRejectionReason/);
  assert.doesNotMatch(shell, /navigationType == \.linkActivated[\s\S]*configuration\.destination\(for: url\)/);
  assert.match(shell, /configuration\.destination\(for: url\)/);
  assert.match(shell, /lastRequestedURL != url/);
  assert.doesNotMatch(shell, /lastRequestedURL = webView\.url/);
  assert.match(shell, /action\.targetFrame\?\.isMainFrame != false/);
  assert.doesNotMatch(shell, /load\(destinationURL,[^\n]*force: true\)/);
  assert.match(shell, /if !webView\.isLoading/);
  assert.match(configuration, /func destination\(for url: URL\)/);
  assert.match(configuration, /configuredQuery == candidateQuery/);
});

test("Glow native URLs are canonical and shared auth policy keeps Glow context", () => {
  const configuration = readFileSync("ios/Shared/AppConfiguration.swift", "utf8");
  const shell = readFileSync("ios/Shared/RouteWebScreen.swift", "utf8");
  assert.match(configuration, /components\.path = normalizedRoutePath\(path\)/);
  assert.doesNotMatch(configuration, /map \{ "\/" \+ \$0 \}/);
  assert.match(configuration, /while path\.count > 1 && path\.hasSuffix\("\/"\)/);
  assert.match(configuration, /nestedURL\.host\?\.lowercased\(\) == "app\.r12\.live"/);
  assert.match(configuration, /normalizedRoutePath\(nestedURL\.path\) == "\/account\/reset"/);
  assert.match(configuration, /return "outside_glow_route_scope"/);
  assert.match(shell, /#if DEBUG[\s\S]*GlowZoneNavigation/);
  assert.match(shell, /diagnosticPath\(url\.path\)/);
  assert.doesNotMatch(shell, /rejected.*absoluteString/);
});

test("Glow redirects do not cause updateUIView to reload the configured tab destination", () => {
  const shell = readFileSync("ios/Shared/RouteWebScreen.swift", "utf8");
  const load = shell.slice(shell.indexOf("func load(_ url:"), shell.indexOf("@objc func refresh"));
  const completion = shell.slice(shell.indexOf("didFinish navigation:"), shell.indexOf("didFailProvisionalNavigation"));
  assert.equal([...shell.matchAll(/context\.coordinator\.load\(url, activation: activation, into: webView\)/g)].length, 2);
  assert.match(load, /lastRequestedURL = url/);
  assert.match(load, /lastActivation != activation/);
  assert.doesNotMatch(completion, /lastRequestedURL|load\(/);
  assert.match(completion, /state\.isLoading = false/);
});

test("password recovery supports click-gated OTP and one-time PKCE on the branded return route", () => {
  const account = readFileSync("app/account/page.tsx", "utf8");
  const reset = readFileSync("components/reset-password-client.tsx", "utf8");
  const resetPage = readFileSync("app/account/reset/page.tsx", "utf8");
  const browserClient = readFileSync("lib/supabase-browser.ts", "utf8");
  const recoveryTemplate = readFileSync("docs/supabase/supabase-reset-password.html", "utf8");
  assert.match(account, /resetParams = new URLSearchParams\(\{ app: context\.app, next: context\.next \}\)/);
  assert.match(reset, /exchangePasswordRecoverySession/);
  assert.match(reset, /verifyPasswordRecoveryToken/);
  assert.match(reset, /Continue to reset password/);
  assert.match(reset, /recoveryAttemptRef/);
  assert.match(reset, /"checking"\|"continue"\|"verifying"\|"ready"\|"invalid"/);
  assert.match(browserClient, /authRedirectSupabase/);
  assert.match(browserClient, /detectSessionInUrl: false/);
  assert.match(browserClient, /isSingleton: false/);
  assert.match(resetPage, /next=\{context\.next\}/);
  assert.match(recoveryTemplate, /\.TokenHash/);
  assert.match(recoveryTemplate, /type=recovery/);
  assert.match(recoveryTemplate, /\.RedirectTo \| urlquery/);
  assert.match(recoveryTemplate, /https:\/\/app\.r12\.live\/account\/reset/);
  assert.doesNotMatch(recoveryTemplate, /\.SiteURL/);
  assert.doesNotMatch(recoveryTemplate, /\.ConfirmationURL/);
});

test("all Glow destinations retain a retry state until automatic setup can return Home", () => {
  const home = readFileSync("app/glow-zone/page.tsx", "utf8");
  const use = readFileSync("app/glow-zone/use/page.tsx", "utf8");
  const buy = readFileSync("app/glow-zone/buy/page.tsx", "utf8");
  const accountApi = readFileSync("app/api/glow-zone/account/route.ts", "utf8");
  assert.match(home, /GlowZoneCustomerGate current="home"/);
  assert.match(use, /GlowZoneCustomerGate current="use"/);
  assert.match(buy, /GlowZoneCustomerGate current="buy"/);
  assert.doesNotMatch(use, /context\.state!=="ready"\)redirect\("\/glow-zone"\)/);
  assert.doesNotMatch(buy, /context\.state !== "ready"\) redirect\("\/glow-zone"\)/);
  assert.match(accountApi, /customerState: "unlinked"/);
  assert.match(accountApi, /customerState: "unavailable"/);
});

test("Glow first login auto-links, returns Home, and later Account navigation stays Account", () => {
  const account = readFileSync("app/account/page.tsx", "utf8");
  const setup = readFileSync("components/glow-zone-account-setup.tsx", "utf8");
  const nav = readFileSync("components/glow-zone-nav.tsx", "utf8");
  const configuration = readFileSync("ios/Shared/AppConfiguration.swift", "utf8");
  const shell = readFileSync("ios/Shared/RouteWebScreen.swift", "utf8");
  assert.match(account, /glowCustomerState === "unlinked" \|\| glowCustomerState === "unavailable"/);
  assert.match(setup, /started\.current/);
  assert.match(setup, /Existing minutes, loyalty and purchase history will be preserved/);
  assert.match(setup, /window\.location\.replace\("\/glow-zone"\)/);
  assert.match(nav, /<a key=\{item\.id\} href=\{item\.href\}/);
  assert.match(configuration, /AppDestination\(title: "Account", path: "\/account\?app=glow&next=%2Fglow-zone"/);
  assert.match(shell, /action\.targetFrame\?\.isMainFrame != false,[\s\S]*configuration\.destination\(for: url\)/);
});

test("account deletion confirmation is constrained to the iPhone viewport", () => {
  const page = readFileSync("app/account/delete/page.tsx", "utf8");
  const css = readFileSync("app/globals.css", "utf8");
  assert.match(page, /account-deletion-page/);
  assert.match(css, /\.account-deletion-page\{[^}]*width:100%;[^}]*min-width:0;[^}]*overflow-x:hidden/);
  assert.match(css, /\.account-deletion-page :where\(p,a,label,\.eyebrow,h1\)\{overflow-wrap:anywhere\}/);
  assert.match(css, /\.account-deletion-request input\{[^}]*min-width:0;[^}]*max-width:100%/);
  assert.match(css, /\.account-deletion-request button\{[^}]*width:100%;[^}]*white-space:normal/);
});

test("verification success requires a confirmed server-authenticated user", () => {
  const callback = readFileSync("components/auth-callback-client.tsx", "utf8");
  const exchange = readFileSync("lib/auth-url-session.ts", "utf8");
  assert.match(callback, /exchangeAuthCodeSession/);
  assert.match(exchange, /client\.auth\.getUser\(\)/);
  assert.match(callback, /email_confirmed_at/);
  assert.doesNotMatch(callback, /onAuthStateChange\(\(_event, session\) => \{ if \(session\?\.user\) finish\(\)/);
});

test("Glow metadata overrides the shared R12 browser identity", () => {
  const layout = readFileSync("app/glow-zone/layout.tsx", "utf8");
  assert.match(layout, /applicationName:"Glow Zone"/);
  assert.match(layout, /glow-zone-icon\.svg/);
  assert.match(layout, /appleWebApp:\{capable:true,statusBarStyle:"black-translucent",title:"Glow Zone"\}/);
});
