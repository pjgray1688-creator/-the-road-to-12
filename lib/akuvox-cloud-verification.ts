import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { akuvoxA02Response } from "./akuvox-a02-response";

type Decision = { allowed?: unknown; decision?: unknown; unlockPermitted?: unknown };
type Input = { deviceId: string; url: URL; authorization: string | null; now?: number };
type Rpc = (args: { p_device_id: string; p_secret: string; p_nonce: string; p_presented_at: string; p_credential: string; p_credential_type: "pin" }) => Promise<{ data: Decision | null; error: { code?: string } | null }>;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function equal(a: string, b: string) {
  return timingSafeEqual(createHash("sha256").update(a).digest(), createHash("sha256").update(b).digest());
}

function deny(status = 200) {
  return { status, body: JSON.stringify({ isvalid: false }), headers: { "Cache-Control": "no-store, no-cache, max-age=0", Pragma: "no-cache", "Content-Type": "application/json; charset=utf-8" } };
}

/** Akuvox sends its PIN in its documented HTTP-command URL. Never log this input. */
export async function verifyAkuvoxCloudRequest(input: Input, rpc: Rpc) {
  if (!UUID.test(input.deviceId) || input.url.href.length > 1024) return deny();
  const authorization = input.authorization;
  if (!authorization?.startsWith("Basic ") || authorization.length > 512) return deny(401);
  let decoded: string;
  try { decoded = Buffer.from(authorization.slice(6), "base64").toString("utf8"); } catch { return deny(401); }
  const colon = decoded.indexOf(":");
  if (colon < 1) return deny(401);
  const username = decoded.slice(0, colon), secret = decoded.slice(colon + 1);
  if (!equal(username, input.deviceId) || secret.length < 32 || input.url.searchParams.getAll("pin").length !== 1) return deny(401);
  const pin = input.url.searchParams.get("pin") ?? "";
  if (!/^\d{6}$/.test(pin)) return deny();
  const now = input.now ?? Date.now();
  try {
    const { data, error } = await rpc({ p_device_id: input.deviceId, p_secret: secret, p_nonce: randomUUID(), p_presented_at: new Date(now).toISOString(), p_credential: pin, p_credential_type: "pin" });
    if (error || !data) return deny();
    return { ...deny(), body: akuvoxA02Response({ allowed: data.allowed === true, decision: data.decision === "allow" ? "allow" : "deny", unlockPermitted: data.unlockPermitted === true }) };
  } catch { return deny(); }
}
