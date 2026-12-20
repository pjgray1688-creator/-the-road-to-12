const INVITATION_TOKEN = /^[a-f0-9]{64}$/i;

/**
 * Capture the bearer token before the address fragment is removed. Storage is
 * only a convenience for the sign-in round trip: a denied sessionStorage must
 * never discard a token that is already present in the email link.
 */
export function captureMemberInvitationToken(
  invitationId: string,
  hash: string,
  readStorage: (key: string) => string | null,
  writeStorage: (key: string, value: string) => void,
) {
  const key = `r12-member-activation:${invitationId}`;
  let token = "";
  try {
    const fromFragment = new URLSearchParams(hash.replace(/^#/, "")).get("token") ?? "";
    token = INVITATION_TOKEN.test(fromFragment) ? fromFragment : readStorage(key) ?? "";
  } catch {
    // A storage API can throw in private contexts. The fragment remains the
    // authoritative in-memory value and must be considered independently.
    try {
      const fromFragment = new URLSearchParams(hash.replace(/^#/, "")).get("token") ?? "";
      token = INVITATION_TOKEN.test(fromFragment) ? fromFragment : "";
    } catch {
      token = "";
    }
  }
  if (!INVITATION_TOKEN.test(token)) return "";
  try { writeStorage(key, token); } catch { /* Keep the valid token in memory. */ }
  return token;
}
