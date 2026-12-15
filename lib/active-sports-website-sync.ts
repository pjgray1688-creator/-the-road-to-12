/**
 * Read-only Active Sports website sync foundation. The trade site is classic
 * ASP and its authenticated selectors/login fields are not verified in this
 * repository, so a concrete catalogue adapter is deliberately injected. A
 * page parser must produce a complete validated snapshot before persistence.
 */

export const ACTIVE_SPORTS_ORIGIN = "https://www.activesportstrade.co.uk";
const MAX_RESPONSE_BYTES = 2_000_000;
const MAX_REQUESTS_PER_RUN = 80;
const REQUEST_GAP_MS = 500;
const REQUEST_TIMEOUT_MS = 15_000;

export type ActiveSportsWebsiteConfig = {
  username: string;
  password: string;
  automationAuthorized: true;
  enabled: true;
};
export type ActiveSportsAvailability = "available" | "unavailable" | "unknown";
export type ActiveSportsWebProductLink = { productId: string; url: string; title: string };
export type ActiveSportsWebsiteVariant = {
  supplierProductId: string;
  supplierVariantId: string;
  supplierSku?: string;
  barcode?: string;
  brand?: string;
  productName: string;
  variant: string;
  size?: string;
  packQuantity?: number;
  availability: "available" | "unavailable";
  costExVatMinor: number;
  vatRate: number;
  observedAt: string;
  sourceUrl: string;
};
export type ActiveSportsWebsiteSnapshot = {
  observedAt: string;
  pagesRead: number;
  variants: ActiveSportsWebsiteVariant[];
};

export type SafeFailureCode = "configuration_missing" | "request_failed" | "authentication_failed" | "catalogue_parse_failed" | "catalogue_incomplete" | "persistence_failed";

export function activeSportsWebsiteConfig(env: NodeJS.ProcessEnv = process.env): ActiveSportsWebsiteConfig | undefined {
  if (env.ACTIVE_SPORTS_WEBSITE_SYNC_ENABLED !== "true" || env.ACTIVE_SPORTS_WEBSITE_AUTOMATION_AUTHORIZED !== "true") return undefined;
  const username = env.ACTIVE_SPORTS_TRADE_USERNAME?.trim();
  const password = env.ACTIVE_SPORTS_TRADE_PASSWORD;
  if (!username || !password?.trim()) return undefined;
  return { username, password, automationAuthorized: true, enabled: true };
}

function decodeHtmlText(value: string) {
  return value.replace(/&nbsp;/gi, " ").replace(/&amp;/gi, "&").replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'").replace(/&lt;/gi, "<").replace(/&gt;/gi, ">")
    .replace(/&#(\d+);/g, (_match, decimal: string) => String.fromCodePoint(Number(decimal)))
    .replace(/&#x([\da-f]+);/gi, (_match, hex: string) => String.fromCodePoint(parseInt(hex, 16)));
}

/** Extract only the stable numeric product ID exposed by public preview links.
 * It intentionally does not infer variant IDs, stock or prices from page text. */
export function parseActiveSportsProductLinks(html: string, pageUrl: string): ActiveSportsWebProductLink[] {
  if (html.length > MAX_RESPONSE_BYTES) throw new Error("catalogue_page_too_large");
  const base = new URL(pageUrl);
  if (base.origin !== ACTIVE_SPORTS_ORIGIN) throw new Error("supplier_origin_not_allowed");
  const links = new Map<string, ActiveSportsWebProductLink>();
  const anchorPattern = /<a\b([^>]*?)href\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))([^>]*)>([\s\S]*?)<\/a\s*>/gi;
  for (const match of html.matchAll(anchorPattern)) {
    const href = decodeHtmlText(match[2] ?? match[3] ?? match[4] ?? "");
    let url: URL;
    try { url = new URL(href, base); } catch { continue; }
    if (url.origin !== ACTIVE_SPORTS_ORIGIN || !/\/popups\/preview\.asp$/i.test(url.pathname)) continue;
    const productId = url.searchParams.get("id") ?? "";
    if (!/^\d{1,12}$/.test(productId)) continue;
    const title = decodeHtmlText((match[6] ?? "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim());
    const row = { productId, url: url.toString(), title };
    const existing = links.get(productId);
    if (existing && existing.url !== row.url) throw new Error("duplicate_supplier_product_id");
    links.set(productId, row);
  }
  return [...links.values()];
}

/** Availability changes only on an explicit positive or negative supplier label. */
export function parseExplicitActiveSportsAvailability(value: unknown): ActiveSportsAvailability {
  const normalized = String(value ?? "").trim().toLowerCase().replace(/[\u2013\u2014]/g, "-").replace(/\s+/g, " ");
  if (/^(in stock|available|available to order|order now)$/.test(normalized)) return "available";
  if (/^(out of stock|unavailable|not available|discontinued)$/.test(normalized)) return "unavailable";
  return "unknown";
}

export function activeSportsVariantIdentity(productId: string, variant: string, size = "") {
  if (!/^\d{1,12}$/.test(productId) || !variant.trim()) throw new Error("supplier_variant_identity_incomplete");
  const normalized = `${variant.normalize("NFKC").trim().toLowerCase().replace(/\s+/g, " ")}|${size.normalize("NFKC").trim().toLowerCase().replace(/\s+/g, " ")}`;
  return `active-sports:web:${productId}:${encodeURIComponent(normalized)}`;
}

export function validateActiveSportsWebsiteSnapshot(snapshot: ActiveSportsWebsiteSnapshot) {
  if (!Number.isInteger(snapshot.pagesRead) || snapshot.pagesRead < 1 || !Array.isArray(snapshot.variants) || snapshot.variants.length < 1) throw new Error("catalogue_incomplete");
  const identities = new Set<string>();
  for (const row of snapshot.variants) {
    if (!/^\d{1,12}$/.test(row.supplierProductId) || !row.supplierVariantId || !row.productName.trim() || !row.variant.trim()) throw new Error("catalogue_variant_identity_incomplete");
    if (row.availability !== "available" && row.availability !== "unavailable") throw new Error("catalogue_variant_availability_unknown");
    if (!Number.isSafeInteger(row.costExVatMinor) || row.costExVatMinor < 0 || !Number.isFinite(row.vatRate) || row.vatRate < 0 || row.vatRate > 1) throw new Error("catalogue_variant_cost_invalid");
    if (!Number.isFinite(Date.parse(row.observedAt))) throw new Error("catalogue_observation_time_invalid");
    const source = new URL(row.sourceUrl);
    if (source.origin !== ACTIVE_SPORTS_ORIGIN) throw new Error("supplier_origin_not_allowed");
    if (identities.has(row.supplierVariantId)) throw new Error("duplicate_supplier_variant_identity");
    identities.add(row.supplierVariantId);
  }
  return snapshot;
}

export type ActiveSportsHttpSession = ReturnType<typeof createActiveSportsHttpSession>;

/** Cookie state is scoped to this object and is never serialized or logged. */
export function createActiveSportsHttpSession(fetchImpl: typeof fetch = fetch, wait: (ms: number) => Promise<void> = ms => new Promise(resolve => setTimeout(resolve, ms))) {
  const cookies = new Map<string, string>();
  let requestCount = 0;
  let lastRequestAt = 0;
  const readCookies = (headers: Headers) => {
    const extended = headers as Headers & { getSetCookie?: () => string[] };
    const values = extended.getSetCookie?.() ?? (headers.get("set-cookie") ? [headers.get("set-cookie") as string] : []);
    for (const value of values) {
      const first = value.split(";")[0];
      const separator = first.indexOf("=");
      if (separator > 0) cookies.set(first.slice(0, separator).trim(), first.slice(separator + 1).trim());
    }
  };
  const throttle = async () => {
    if (requestCount >= MAX_REQUESTS_PER_RUN) throw new Error("supplier_request_limit_reached");
    const sinceLast = Date.now() - lastRequestAt;
    if (sinceLast < REQUEST_GAP_MS) await wait(REQUEST_GAP_MS - sinceLast);
    lastRequestAt = Date.now();
    requestCount += 1;
  };
  const cookieHeader = () => [...cookies].map(([name, value]) => `${name}=${value}`).join("; ");
  const readHtmlBody = async (response: Response) => {
    const contentType = response.headers.get("content-type") ?? "";
    if (!/text\/html|application\/xhtml\+xml/i.test(contentType)) throw new Error("supplier_response_not_html");
    const contentLength = Number(response.headers.get("content-length") ?? 0);
    if (contentLength > MAX_RESPONSE_BYTES) throw new Error("supplier_response_too_large");
    if (!response.body) return "";
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    while (true) {
      const result = await reader.read();
      if (result.done) break;
      total += result.value.byteLength;
      if (total > MAX_RESPONSE_BYTES) { await reader.cancel(); throw new Error("supplier_response_too_large"); }
      chunks.push(result.value);
    }
    const combined = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) { combined.set(chunk, offset); offset += chunk.byteLength; }
    return new TextDecoder().decode(combined);
  };
  return {
    async getHtml(input: string) {
      let url = new URL(input, ACTIVE_SPORTS_ORIGIN);
      if (url.origin !== ACTIVE_SPORTS_ORIGIN) throw new Error("supplier_origin_not_allowed");
      let response: Response | undefined;
      for (let redirectCount = 0; redirectCount <= 3; redirectCount += 1) {
        await throttle();
        for (let attempt = 0; attempt < 3; attempt += 1) {
          const controller = new AbortController();
          const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
          try {
            const cookiesForRequest = cookieHeader();
            response = await fetchImpl(url, { method: "GET", redirect: "manual", signal: controller.signal, headers: { accept: "text/html,application/xhtml+xml", ...(cookiesForRequest ? { cookie: cookiesForRequest } : {}) } });
            readCookies(response.headers);
            if (response.status === 429 || response.status >= 500) {
              if (attempt < 2) { await wait(250 * (2 ** attempt)); continue; }
            }
            break;
          } catch (error) {
            if (attempt === 2) throw new Error("supplier_request_failed", { cause: error });
            await wait(250 * (2 ** attempt));
          } finally { clearTimeout(timeout); }
        }
        if (!response) throw new Error("supplier_request_failed");
        if ([301, 302, 303, 307, 308].includes(response.status)) {
          const location = response.headers.get("location");
          if (!location || redirectCount === 3) throw new Error("supplier_redirect_invalid");
          url = new URL(location, url);
          if (url.origin !== ACTIVE_SPORTS_ORIGIN) throw new Error("supplier_origin_not_allowed");
          continue;
        }
        if (!response.ok) throw new Error(response.status === 401 || response.status === 403 ? "supplier_authentication_failed" : "supplier_request_failed");
        return readHtmlBody(response);
      }
      throw new Error("supplier_redirect_invalid");
    },
    async postLoginForm(input: string, fields: URLSearchParams) {
      const url = new URL(input, ACTIVE_SPORTS_ORIGIN);
      if (url.origin !== ACTIVE_SPORTS_ORIGIN || !/^\/account\/login\.asp$/i.test(url.pathname)) throw new Error("supplier_login_path_not_allowed");
      await throttle();
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
      try {
        const cookiesForRequest = cookieHeader();
        const response = await fetchImpl(url, {
          method: "POST", redirect: "manual", signal: controller.signal,
          headers: { accept: "text/html,application/xhtml+xml", "content-type": "application/x-www-form-urlencoded", ...(cookiesForRequest ? { cookie: cookiesForRequest } : {}) },
          body: fields.toString(),
        });
        readCookies(response.headers);
        const location = response.headers.get("location");
        if (location && new URL(location, url).origin !== ACTIVE_SPORTS_ORIGIN) throw new Error("supplier_origin_not_allowed");
        if (response.status === 401 || response.status === 403) throw new Error("supplier_authentication_failed");
        if (response.status >= 500 || response.status === 429) throw new Error("supplier_request_failed");
        if (!response.ok && ![301, 302, 303, 307, 308].includes(response.status)) throw new Error("supplier_authentication_failed");
        return { status: response.status, location: location ? new URL(location, url).toString() : undefined };
      } finally { clearTimeout(timeout); }
    },
    dispose() { cookies.clear(); },
    get requests() { return requestCount; },
  };
}

export interface ActiveSportsWebsiteAdapter {
  readSnapshot(config: ActiveSportsWebsiteConfig, session: ActiveSportsHttpSession): Promise<ActiveSportsWebsiteSnapshot>;
}

/** Atomic adapter boundary: validation must finish before the caller can write. */
export async function runActiveSportsWebsiteSync<T>(input: {
  env?: NodeJS.ProcessEnv;
  adapter: ActiveSportsWebsiteAdapter;
  persistSnapshot: (snapshot: ActiveSportsWebsiteSnapshot) => Promise<T>;
  notifyFailure: (failure: { code: SafeFailureCode; retainLastKnownGood: true }) => Promise<void>;
  fetchImpl?: typeof fetch;
}) {
  const config = activeSportsWebsiteConfig(input.env);
  if (!config) return { status: "disabled" as const, updated: false, retainLastKnownGood: true as const };
  const session = createActiveSportsHttpSession(input.fetchImpl);
  let stage: "catalogue" | "persistence" = "catalogue";
  try {
    const snapshot = validateActiveSportsWebsiteSnapshot(await input.adapter.readSnapshot(config, session));
    stage = "persistence";
    const persisted = await input.persistSnapshot(snapshot);
    return { status: "succeeded" as const, updated: true, observedAt: snapshot.observedAt, pagesRead: snapshot.pagesRead, variantsRead: snapshot.variants.length, persisted };
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    const code: SafeFailureCode = stage === "persistence" ? "persistence_failed"
      : message.includes("authentication") ? "authentication_failed"
      : message.includes("incomplete") || message.includes("identity") || message.includes("availability_unknown") || message.includes("cost_invalid") ? "catalogue_incomplete"
      : message.includes("catalogue") || message.includes("variant") || message.includes("supplier_origin") ? "catalogue_parse_failed" : "request_failed";
    try { await input.notifyFailure({ code, retainLastKnownGood: true }); } catch { /* Failure notification cannot turn failed supplier data into a write. */ }
    return { status: "failed" as const, updated: false, retainLastKnownGood: true as const, failureCode: code };
  } finally { session.dispose(); }
}
