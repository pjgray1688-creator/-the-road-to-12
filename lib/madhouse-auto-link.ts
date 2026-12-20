type LinkRpcClient = {
  rpc(name: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error: unknown }>;
};

type AuthIdentity = { email_confirmed_at?: string | null };

/** Preserve invitation redemption/audit before the Member Area redirect. */
export function memberLinkReturnTo(next: string, state: unknown) {
  if (state !== "linked") return next;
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
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const result = await client.rpc("club_auto_link_verified_imported_member", {});
      if (!result.error && result.data && typeof result.data === "object") {
        const state = (result.data as { state?: unknown }).state;
        return typeof state === "string" ? state : "unavailable";
      }
    } catch {
      // A verified auth session may just have been persisted. The database
      // claimant is idempotent, so one immediate retry is safe.
    }
    if (attempt === 0) await new Promise(resolve => setTimeout(resolve, 150));
  }
  return "unavailable";
}
