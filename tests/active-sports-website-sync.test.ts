import test from "node:test";
import assert from "node:assert/strict";
import {
  ACTIVE_SPORTS_ORIGIN,
  activeSportsVariantIdentity,
  activeSportsWebsiteConfig,
  createActiveSportsHttpSession,
  parseActiveSportsProductLinks,
  parseExplicitActiveSportsAvailability,
  runActiveSportsWebsiteSync,
  type ActiveSportsWebsiteSnapshot,
} from "@/lib/active-sports-website-sync";

test("website setup remains disabled until both written authorization and explicit enablement are present", () => {
  const base = { NODE_ENV: "test", ACTIVE_SPORTS_TRADE_USERNAME: "trade-user", ACTIVE_SPORTS_TRADE_PASSWORD: "do-not-print" } as NodeJS.ProcessEnv;
  assert.equal(activeSportsWebsiteConfig(base), undefined);
  assert.equal(activeSportsWebsiteConfig({ ...base, ACTIVE_SPORTS_WEBSITE_SYNC_ENABLED: "true" }), undefined);
  assert.equal(activeSportsWebsiteConfig({ ...base, ACTIVE_SPORTS_WEBSITE_SYNC_ENABLED: "true", ACTIVE_SPORTS_WEBSITE_AUTOMATION_AUTHORIZED: "true" })?.username, "trade-user");
});

test("public product links retain numeric supplier product IDs and reject foreign origins", () => {
  const html = '<a href="/popups/preview.asp?id=6182">CNP Cream of Rice 2kg</a><a href="https://evil.example/popups/preview.asp?id=9">ignore</a>';
  assert.deepEqual(parseActiveSportsProductLinks(html, `${ACTIVE_SPORTS_ORIGIN}/trade-sports-supplements/cnp-trade`), [
    { productId: "6182", url: `${ACTIVE_SPORTS_ORIGIN}/popups/preview.asp?id=6182`, title: "CNP Cream of Rice 2kg" },
  ]);
  assert.throws(() => parseActiveSportsProductLinks(html, "https://evil.example/catalogue"), /origin_not_allowed/);
});

test("availability parsing never translates empty or unrecognized text into unavailable", () => {
  assert.equal(parseExplicitActiveSportsAvailability("In stock"), "available");
  assert.equal(parseExplicitActiveSportsAvailability("Out of stock"), "unavailable");
  assert.equal(parseExplicitActiveSportsAvailability(""), "unknown");
  assert.equal(parseExplicitActiveSportsAvailability("Login to see prices"), "unknown");
  assert.equal(activeSportsVariantIdentity("6182", "Cherry Bakewell", "2kg"), "active-sports:web:6182:cherry%20bakewell%7C2kg");
});

test("HTTP session keeps cookies in memory and refuses cross-origin requests", async () => {
  const seen: Array<{ url: string; cookie?: string }> = [];
  const session = createActiveSportsHttpSession(async (input, init) => {
    seen.push({ url: String(input), cookie: new Headers(init?.headers).get("cookie") ?? undefined });
    return new Response("<html>ok</html>", { headers: { "content-type": "text/html", "set-cookie": "ASPSESSIONID=ephemeral; Path=/; HttpOnly; Secure" } });
  }, async () => undefined);
  await session.getHtml(`${ACTIVE_SPORTS_ORIGIN}/catalogue`);
  await session.getHtml(`${ACTIVE_SPORTS_ORIGIN}/catalogue?page=2`);
  assert.equal(seen[1].cookie, "ASPSESSIONID=ephemeral");
  assert.equal(session.requests, 2);
  session.dispose();
  await assert.rejects(() => session.getHtml("https://evil.example/catalogue"), /origin_not_allowed/);
});

test("trade login POST is restricted to the supplier login endpoint and is never retried", async () => {
  let requests = 0;
  const session = createActiveSportsHttpSession(async (_input, init) => {
    requests += 1;
    assert.equal(init?.method, "POST");
    assert.equal(new URLSearchParams(String(init?.body)).get("username"), "trade-user");
    return new Response(null, { status: 403 });
  }, async () => undefined);
  await assert.rejects(() => session.postLoginForm("/account/login.asp", new URLSearchParams({ username: "trade-user", password: "secret" })), /authentication_failed/);
  assert.equal(requests, 1);
  await assert.rejects(() => session.postLoginForm("https://www.activesportstrade.co.uk/orders/submit.asp", new URLSearchParams()), /login_path_not_allowed/);
});

test("incomplete scrape notifies safely and cannot persist partial stock or price data", async () => {
  const env = { NODE_ENV: "test", ACTIVE_SPORTS_TRADE_USERNAME: "trade-user", ACTIVE_SPORTS_TRADE_PASSWORD: "secret-do-not-log", ACTIVE_SPORTS_WEBSITE_SYNC_ENABLED: "true", ACTIVE_SPORTS_WEBSITE_AUTOMATION_AUTHORIZED: "true" } as NodeJS.ProcessEnv;
  let persisted = false;
  const failures: unknown[] = [];
  const snapshot: ActiveSportsWebsiteSnapshot = { observedAt: new Date().toISOString(), pagesRead: 1, variants: [{
    supplierProductId: "6182", supplierVariantId: "active-sports:web:6182:cherry%20bakewell%7C2kg", productName: "CNP Cream of Rice", variant: "Cherry Bakewell",
    availability: "unknown" as never, costExVatMinor: 1000, vatRate: 0.2, observedAt: new Date().toISOString(), sourceUrl: `${ACTIVE_SPORTS_ORIGIN}/popups/preview.asp?id=6182`,
  }] };
  const result = await runActiveSportsWebsiteSync({ env, adapter: { async readSnapshot() { return snapshot; } }, async persistSnapshot() { persisted = true; }, async notifyFailure(value) { failures.push(value); } });
  assert.equal(result.status, "failed");
  assert.equal(result.retainLastKnownGood, true);
  assert.equal(persisted, false);
  assert.deepEqual(failures, [{ code: "catalogue_incomplete", retainLastKnownGood: true }]);
  assert.equal(JSON.stringify(failures).includes("secret-do-not-log"), false);
});
