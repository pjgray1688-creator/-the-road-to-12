type LinkRpcClient = {
  rpc(name: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error: unknown }>;
};

type AuthIdentity = { email_confirmed_at?: string | null };

/** Preserve invitation redemption/audit before the Member Area redirect. */
export function memberLinkReturnTo(next: string, state: unknown) {
  const joiningDestination = () => {
    try {
      const destination = new URL(next, "https://app.r12.live");
      return destination.origin === "https://app.r12.live"
        && (destination.pathname === "/join" || destination.pathname.startsWith("/join/"));
    } catch { return false; }
  };
  if (state === "link_failed") {
    if (joiningDestination()) return next;
    try {
      const destination = new URL(next, "https://app.r12.live");
      if (destination.origin === "https://app.r12.live" && destination.pathname === "/member-hub/activate") return next;
    } catch { /* Invalid destinations are already rejected by auth-return. */ }
    return "/member-hub?membershipLinkIssue=1";
  }
  if (state !== "linked") return next;
  if (joiningDestination()) return next;
  try {
    const destination = new URL(next, "https://app.r12.live");
    if (destination.origin === "https://app.r12.live" && destination.pathname === "/member-hub/activate") return next;
  } catch { /* Invalid destinations are already rejected by auth-return. */ }
  return "/member-hub?membershipLinked=1";
}

export async function autoLinkVerifiedMadhouseMember(
  client: LinkRpcClient,
  organisation: { slug?: string | null } | undefined,
  user: AuthIdentity,
) {
  if (organisation && organisation.slug !== "madhouse-gym") return "not_applicable";
  if (!user.email_confirmed_at) return "email_verification_required";
  let finalFailure = "rpc_error";
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const result = await client.rpc("club_auto_link_verified_imported_member", {});
      if (result.error) {
        // Keep the raw PostgREST payload out of the UI, but retain its stable
        // code in diagnostics. Authentication is not evidence that the member
        // link succeeded.
        const code = typeof result.error === "object" && result.error && "code" in result.error
          ? String((result.error as { code?: unknown }).code ?? "")
          : "rpc_error";
        finalFailure = code || "rpc_error";
        if (attempt === 1) console.error("[madhouse-member-link] verified linking RPC failed", { code: finalFailure });
      } else if (result.data && typeof result.data === "object") {
        const state = (result.data as { state?: unknown }).state;
        return typeof state === "string" ? state : "unavailable";
      }
    } catch (error) {
      // A verified auth session may just have been persisted. The database
      // claimant is idempotent, so one immediate retry is safe.
      if (attempt === 1) {
        finalFailure = error instanceof Error ? error.name : "unknown_error";
        console.error("[madhouse-member-link] verified linking request failed", {
          name: finalFailure,
        });
      }
    }
    if (attempt === 0) await new Promise(resolve => setTimeout(resolve, 150));
  }
  return "link_failed";
}
