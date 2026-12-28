// Cloudflare receives the device-local GET; only an HTTPS POST body reaches R12.
// Do not enable logs, trace sampling, live tail, or any request URL logging.
const UPSTREAM = 'https://app.r12.live/api/club/access/decision';
const HARDWARE = 'ROTHERHAM-A02S-01';
const TEST_PIN = '000000';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const TOKEN = /^[a-f0-9]{64}$/;
const PIN = /^[0-9]{6}$/;
const headers = {
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'private, no-store, max-age=0',
  'pragma': 'no-cache',
  'x-content-type-options': 'nosniff',
};
const response = (valid = false) => new Response(JSON.stringify({isvalid: valid === true}), {status: 200, headers});
const bytes = s => new TextEncoder().encode(s);
function equal(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
async function fingerprint(pin, token) {
  const key = await crypto.subtle.importKey('raw', bytes(token), {name: 'HMAC', hash: 'SHA-256'}, false, ['sign']);
  return Array.from(new Uint8Array(await crypto.subtle.sign('HMAC', key, bytes(pin))), b => b.toString(16).padStart(2, '0')).join('');
}
export class DoorGuard {
  constructor(ctx) { this.storage = ctx.storage; }
  async fetch(request) {
    try {
      const {fingerprint: fp} = await request.json();
      if (!TOKEN.test(fp)) return new Response(null, {status: 403});
      const now = Date.now();
      const allowed = await this.storage.transaction(async tx => {
        const prior = await tx.get('window') || {start: now, count: 0, recent: {}};
        const fresh = prior.start + 60_000 > now;
        const state = fresh ? prior : {start: now, count: 0, recent: {}};
        for (const [key, expires] of Object.entries(state.recent)) if (expires <= now) delete state.recent[key];
        if (state.count >= 60 || state.recent[fp] > now) return false;
        state.count++;
        state.recent[fp] = now + 10_000;
        await tx.put('window', state);
        return true;
      });
      return new Response(null, {status: allowed ? 204 : 429});
    } catch { return new Response(null, {status: 403}); }
  }
}
export async function handle(request, env, fetcher = fetch, now = Date.now) {
  const started = now();
  try {
    const url = new URL(request.url);
    if (request.method !== 'GET' || url.protocol !== 'https:' || url.pathname !== '/verify' || url.href.length > 1024) return response();
    // Both query names match Cloudflare's sensitive-parameter redaction heuristics.
    // Worker observability and invocation logs must nevertheless remain disabled.
    const allowedKeys = new Set(['accessKey', 'deviceId', 'gatewayToken']);
    if ([...url.searchParams.keys()].some(k => !allowedKeys.has(k)) ||
        [...allowedKeys].some(k => url.searchParams.getAll(k).length !== 1)) return response();
    const pin = url.searchParams.get('accessKey') || '';
    const token = url.searchParams.get('gatewayToken') || '';
    const src = request.headers.get('CF-Connecting-IP') || '';
    const ips = (env.SITE_IPS || '').split(',').map(s => s.trim()).filter(Boolean);
    if (!src || !ips.includes(src) || !PIN.test(pin) ||
        !TOKEN.test(token) || !TOKEN.test(env.GATEWAY_TOKEN || '') || !equal(token, env.GATEWAY_TOKEN) ||
        url.searchParams.get('deviceId') !== HARDWARE) return response();
    const mode = env.MODE;
    if (mode !== 'probe' && mode !== 'live') return response();
    if (mode === 'probe' && pin !== TEST_PIN) return response();
    if (!UUID.test(env.R12_DEVICE_ID || '') || typeof env.R12_DEVICE_SECRET !== 'string' || env.R12_DEVICE_SECRET.length < 32 || !env.DOOR_GUARD) return response();
    const fp = await fingerprint(pin, env.GATEWAY_TOKEN);
    const guard = env.DOOR_GUARD.get(env.DOOR_GUARD.idFromName(HARDWARE));
    const g = await guard.fetch('https://guard.invalid/claim', {method:'POST', body:JSON.stringify({fingerprint:fp}), signal:AbortSignal.timeout(700)});
    if (g.status !== 204) return response();
    const remaining = 2400 - (now() - started);
    if (remaining < 250) return response();
    const upstream = await fetcher(UPSTREAM, {
      method: 'POST', redirect: 'error', cache: 'no-store',
      headers: {
        authorization: `Bearer ${env.R12_DEVICE_SECRET}`,
        'content-type': 'application/json',
        'x-r12-device-id': env.R12_DEVICE_ID,
        'x-r12-request-nonce': crypto.randomUUID(),
        'x-r12-presented-at': new Date(now()).toISOString(),
      },
      body: JSON.stringify({credential:pin,credentialType:'pin'}),
      signal: AbortSignal.timeout(remaining),
    });
    if (!upstream.ok) return response();
    const d = await upstream.json();
    // Probe mode never opens the relay, even if the server unexpectedly allows.
    return response(mode === 'live' && d?.allowed === true && d?.decision === 'allow' && d?.unlockPermitted === true);
  } catch { return response(); }
}
const worker = {fetch(request, env) { return handle(request, env); }};
export default worker;
