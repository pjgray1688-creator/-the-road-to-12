"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { AuthBrand } from "@/components/auth-brand";
import { authReturnUrlWithoutCredentials, exchangeAuthCodeSession } from "@/lib/auth-url-session";
import { authRedirectSupabase } from "@/lib/supabase-browser";
import { autoLinkVerifiedMadhouseMember, memberLinkReturnTo } from "@/lib/madhouse-auto-link";
import { authAccountHref, authApps, nativeContinuationUrl, type AuthApp } from "@/lib/auth-app";

export function AuthCallbackClient({ app, next, oauth = false, providerError }: { app: AuthApp; next: string; oauth?: boolean; providerError?: string }) {
  const [message, setMessage] = useState(providerError ?? (oauth ? "Signing you in securely…" : "Verifying your email securely…"));
  const [verified, setVerified] = useState(false);
  const clientRef = useRef<ReturnType<typeof authRedirectSupabase> | null>(null);
  const exchangeAttemptRef = useRef<ReturnType<typeof exchangeAuthCodeSession> | null>(null);

  useEffect(() => {
    const href = window.location.href;
    if (providerError) return;
    const supabase = clientRef.current ?? authRedirectSupabase();
    clientRef.current = supabase;
    exchangeAttemptRef.current ??= exchangeAuthCodeSession(supabase, href);
    let active = true;
    let redirectTimer: number | undefined;
    void exchangeAttemptRef.current.then(async result => {
      window.history.replaceState(window.history.state, "", authReturnUrlWithoutCredentials(href));
      if (!active) return;
      if (!result.ok || result.redirectType === "recovery" || !result.user.email_confirmed_at) {
        setMessage(oauth ? "We couldn't complete provider sign-in. Try again or continue with email." : "This verification link is invalid or has expired. Request a fresh email or sign in if you already verified.");
        return;
      }
      if (oauth) {
        const metadata = result.user.user_metadata ?? {};
        const firstName = String(metadata.first_name ?? metadata.given_name ?? "").trim();
        const lastName = String(metadata.last_name ?? metadata.family_name ?? "").trim();
        const fullName = String(metadata.full_name ?? metadata.name ?? [firstName, lastName].filter(Boolean).join(" ")).trim();
        if ((!metadata.first_name && firstName) || (!metadata.last_name && lastName) || (!metadata.display_name && fullName)) {
          const profileMetadata: Record<string, string> = {};
          if (!metadata.first_name && firstName) profileMetadata.first_name = firstName.slice(0, 80);
          if (!metadata.last_name && lastName) profileMetadata.last_name = lastName.slice(0, 80);
          if (!metadata.display_name && fullName) profileMetadata.display_name = fullName.slice(0, 80);
          await supabase.auth.updateUser({ data: profileMetadata }).catch(() => undefined);
        }
      }
      // Account creation and sign-in from web or native auth callbacks use the
      // same verified-email Madhouse claimant. A missing/ambiguous match is a
      // normal no-op; the backend remains the authority for identity safety.
      const membershipLinkState = await autoLinkVerifiedMadhouseMember(supabase, undefined, result.user);
      try { window.sessionStorage.removeItem("r12.pending-auth-email"); } catch {}
      const destination = memberLinkReturnTo(next, membershipLinkState);
      if (membershipLinkState === "linked" && destination === "/member-hub?membershipLinked=1") {
        window.location.replace(destination);
        return;
      }
      setVerified(true);
      setMessage(membershipLinkState === "link_failed"
        ? "Your R12 account is verified, but we couldn’t confirm the Madhouse membership link. Continue to the Member Area to retry; if your membership is still missing, contact Madhouse support."
        : `Your email is verified. Continue to ${authApps[app].name}.`);
      redirectTimer = window.setTimeout(() => window.location.replace(destination), 900);
    });
    return () => { active = false; if (redirectTimer) window.clearTimeout(redirectTimer); };
  }, [app, next, oauth, providerError]);

  return <main className={`legal-page account-page auth-page verification-page auth-product-page auth-product-page-${app}`}><AuthBrand app={app} /><h1>{verified ? oauth ? "You're signed in" : "Email verified" : oauth ? "Signing you in" : "Verifying your email"}</h1><p className="verification-copy" role="status">{message}</p>{verified ? <><Link className="primary" href={next}>Continue on the web</Link><a className="secondary" href={nativeContinuationUrl(app)}>Open {authApps[app].name}</a></> : <Link className="verification-back" href={authAccountHref(app, "signIn", next)}>Continue to sign in</Link>}</main>;
}
