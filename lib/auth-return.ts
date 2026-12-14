import { authApps, resolveAuthApp, returnToForApp, type AuthApp } from "@/lib/auth-app";

export const R12_CANONICAL_AUTH_ORIGIN = "https://app.r12.live";

export function safeInternalReturnTo(value: string | null | undefined) {
  if (!value || !value.startsWith("/") || value.startsWith("//") || value.includes("\\") || /^[a-z][a-z0-9+.-]*:/i.test(value)) return undefined;
  return value;
}

export function authCallbackUrl(origin: string, next: string | null | undefined, requestedApp?: string | null) {
  const safeNext = safeInternalReturnTo(next);
  const app = resolveAuthApp({ app: requestedApp, next: safeNext });
  const destination = returnToForApp(app, safeNext, true);
  const params = new URLSearchParams({ app, next: destination });
  return `${origin}/auth/callback?${params.toString()}`;
}

export function authProviderCallbackUrl(origin: string, requestedApp: AuthApp, next: string) {
  const callback = new URL(authCallbackUrl(origin, next, requestedApp));
  callback.searchParams.set("oauth", "1");
  return callback.toString();
}

export function nativeAuthCallbackUrl(app: AuthApp, next: string) {
  const params = new URLSearchParams({ app, next: returnToForApp(app, safeInternalReturnTo(next), true), oauth: "1" });
  return `${authApps[app].nativeScheme}://auth/callback?${params.toString()}`;
}

export function authVerificationHref(app: AuthApp, next: string, email: string) {
  const destination = authDestination({ app, next }, true);
  const params = new URLSearchParams({ app: destination.app, next: destination.next });
  const address = email.trim().slice(0, 254);
  if (address) params.set("email", address);
  return `/account/verify?${params.toString()}`;
}

export function authDestination(input: { app?: string | null; privacyApp?: string | null; next?: string | null }, registration = false): { app: AuthApp; next: string } {
  const safeNext = safeInternalReturnTo(input.next);
  const app = resolveAuthApp({ app: input.app, privacyApp: input.privacyApp, next: safeNext });
  return { app, next: returnToForApp(app, safeNext, registration) };
}

export type AuthRequestInput = { app?: string | null; privacyApp?: string | null; next?: string | null; mode?: string | null };

export function authRequestContext(input: AuthRequestInput, registration = false) {
  const destination = authDestination(input, registration);
  const mode = input.mode === "signUp" || input.mode === "forgot" ? input.mode : "signIn";
  const explicitAuthRequest = (input.mode === "signIn" || input.mode === "signUp") && Boolean(safeInternalReturnTo(input.next));
  return { ...destination, mode, continueAuthenticatedSession: explicitAuthRequest } as const;
}

export function passwordRecoveryDestination(input: { app?: string | null; next?: string | null; redirect_to?: string | null }) {
  let nested: { app?: string | null; next?: string | null } = {};
  if (input.redirect_to) {
    try {
      const redirect = new URL(input.redirect_to);
      if (redirect.pathname === "/account/reset") nested = { app: redirect.searchParams.get("app"), next: redirect.searchParams.get("next") };
    } catch {
      // Malformed context is ignored; authDestination supplies safe defaults.
    }
  }
  return authDestination({ app: input.app ?? nested.app, next: input.next ?? nested.next });
}

export function authFallbackFor(app: AuthApp, registration = false) {
  return registration ? authApps[app].registrationReturnTo : authApps[app].defaultReturnTo;
}

export function staffClaimReturnTo(grant: string | null | undefined) {
  if (!grant || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(grant)) return "/club/staff/claim";
  return `/club/staff/claim?grant=${encodeURIComponent(grant)}`;
}
