const PLAY_REVIEWER_EMAIL = "staff@r12.live";
const COACH_REVIEWER_EMAIL = "appreview.staff@r12.live";
const PREVIEW_REVIEWER_METADATA_KEY = "r12_play_reviewer_demo";

type ReviewerMetadata = Record<string, unknown> | null | undefined;

function playReviewerEnabledForEnvironment(email: string | null | undefined, appMetadata: ReviewerMetadata, deploymentEnvironment = process.env.VERCEL_ENV): boolean {
  if (!isPlayReviewerEmail(email)) return false;
  // The production Play Store reviewer identity is intentionally demo-only.
  // Preview may also contain an operational account with that same email, so
  // Preview requires a separate server-controlled app_metadata marker.
  return deploymentEnvironment !== "preview" || appMetadata?.[PREVIEW_REVIEWER_METADATA_KEY] === true;
}

export function isPlayReviewerEmail(email: string | null | undefined): boolean {
  return email?.trim().toLowerCase() === PLAY_REVIEWER_EMAIL;
}

export function isCoachReviewerEmail(email: string | null | undefined): boolean {
  return email?.trim().toLowerCase() === COACH_REVIEWER_EMAIL;
}

/** Only the published policy is public; operational Club routes retain their gates. */
export function isPublicClubPrivacyRequest(pathname: string, method: string): boolean {
  return pathname === "/club/privacy" && (method === "GET" || method === "HEAD");
}

export function playReviewerClubRequestPolicy(email: string | null | undefined, pathname: string, method: string, appMetadata?: ReviewerMetadata, deploymentEnvironment = process.env.VERCEL_ENV): "allow" | "demo" | "deny" {
  if (isPublicClubPrivacyRequest(pathname, method)) return "allow";
  if (!playReviewerEnabledForEnvironment(email, appMetadata, deploymentEnvironment)) return "allow";
  if (pathname === "/api/club" || pathname.startsWith("/api/club/")) return "deny";
  if (pathname === "/club" || pathname.startsWith("/club/")) {
    if (method !== "GET" && method !== "HEAD") return "deny";
    if (pathname === "/club/manifest.webmanifest" || pathname === "/club/reviewer" || pathname.startsWith("/club/reviewer/")) return "allow";
    return "demo";
  }
  return "allow";
}

/** Coach review pages are synthetic; the review identity cannot invoke Coach APIs or mutations. */
export function playReviewerCoachRequestPolicy(email: string | null | undefined, pathname: string, method: string): "allow" | "deny" {
  if (!isCoachReviewerEmail(email)) return "allow";
  if (pathname === "/api/coach" || pathname.startsWith("/api/coach/")) return "deny";
  if ((pathname === "/coach" || pathname.startsWith("/coach/")) && method !== "GET" && method !== "HEAD") return "deny";
  return "allow";
}

/** The Play reviewer is an app-only demo identity, never a Club role. */
export function hasPlayReviewerEntitlement(user: { email?: string | null; email_confirmed_at?: string | null; app_metadata?: ReviewerMetadata } | null | undefined, deploymentEnvironment = process.env.VERCEL_ENV): boolean {
  return Boolean(user?.email_confirmed_at) && playReviewerEnabledForEnvironment(user?.email, user?.app_metadata, deploymentEnvironment);
}

export function hasCoachReviewerEntitlement(user: { email?: string | null; email_confirmed_at?: string | null } | null | undefined): boolean {
  return isCoachReviewerEmail(user?.email) && Boolean(user?.email_confirmed_at);
}
