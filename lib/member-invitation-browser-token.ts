const INVITATION_TOKEN = /^[a-f0-9]{64}$/i;
const INVITATION_ID = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;

/** Move a delivered email bearer out of the HTTP query before Next renders. */
export function memberInvitationFragmentRedirect(requestUrl: string) {
  const url = new URL(requestUrl);
  if (url.pathname !== "/member-hub/activate") return null;
  const invitationId = url.searchParams.get("invitation") ?? "";
  const token = url.searchParams.get("token") ?? "";
  if (!INVITATION_ID.test(invitationId) || !INVITATION_TOKEN.test(token)) return null;
  url.searchParams.delete("token");
  url.hash = new URLSearchParams({ token }).toString();
  return url.toString();
}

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
  search = "",
) {
  const key = `r12-member-activation:${invitationId}`;
  let token = "";
  try {
    const fromQuery = new URLSearchParams(search.replace(/^\?/, "")).get("token") ?? "";
    const fromFragment = new URLSearchParams(hash.replace(/^#/, "")).get("token") ?? "";
    const presented = INVITATION_TOKEN.test(fromQuery) ? fromQuery : fromFragment;
    token = INVITATION_TOKEN.test(presented) ? presented : readStorage(key) ?? "";
  } catch {
    // A storage API can throw in private contexts. The fragment remains the
    // authoritative in-memory value and must be considered independently.
    try {
      const fromFragment = new URLSearchParams(hash.replace(/^#/, "")).get("token") ?? "";
      const fromQuery = new URLSearchParams(search.replace(/^\?/, "")).get("token") ?? "";
      const presented = INVITATION_TOKEN.test(fromQuery) ? fromQuery : fromFragment;
      token = INVITATION_TOKEN.test(presented) ? presented : "";
    } catch {
      token = "";
    }
  }
  if (!INVITATION_TOKEN.test(token)) return "";
  try { writeStorage(key, token); } catch { /* Keep the valid token in memory. */ }
  return token;
}
