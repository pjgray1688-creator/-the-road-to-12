import { verifyGoCardlessSignature } from "./join-provider-crypto";
import type { GoCardlessAccountKey } from "./gocardless-account-reconciliation";

export function identifyGoCardlessWebhookAccount(body: string, signature: string | null, env: NodeJS.ProcessEnv = process.env): GoCardlessAccountKey | null {
  if (!signature) return null;
  const matches: GoCardlessAccountKey[] = [];
  for (const account of ["carlton", "rotherham"] as const) {
    const secret = env[account === "carlton" ? "GOCARDLESS_CARLTON_WEBHOOK_SECRET" : "GOCARDLESS_ROTHERHAM_WEBHOOK_SECRET"]?.trim();
    if (secret && verifyGoCardlessSignature(body, signature, secret)) matches.push(account);
  }
  return matches.length === 1 ? matches[0] : null;
}
