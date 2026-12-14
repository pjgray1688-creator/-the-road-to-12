"use client";

import { useEffect, useState } from "react";
import { browserSupabase } from "@/lib/supabase-browser";
import { authProviderCallbackUrl, nativeAuthCallbackUrl } from "@/lib/auth-return";
import type { AuthApp } from "@/lib/auth-app";

type Provider = "apple" | "google";

function GoogleMark() {
  return <svg aria-hidden="true" viewBox="0 0 48 48"><path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5Z"/><path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.91c-.58 2.96-2.26 5.48-4.77 7.18l7.73 6C44.38 38.08 46.98 31.94 46.98 24.55Z"/><path fill="#FBBC05" d="m10.53 28.59-7.98-6.19A23.9 23.9 0 0 0 0 24c0 3.86.93 7.5 2.56 10.78l7.97-6.19a14.3 14.3 0 0 1 0-0Z"/><path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.9-5.8l-7.73-6c-2.14 1.45-4.88 2.3-8.17 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48Z"/></svg>;
}

function AppleMark() {
  return <svg aria-hidden="true" viewBox="0 0 24 24"><path fill="currentColor" d="M16.37 12.54c.02 2.2 1.93 2.94 1.95 2.95-.02.05-.3 1.05-.99 2.08-.6.9-1.23 1.79-2.22 1.81-.97.02-1.28-.58-2.39-.58-1.12 0-1.46.56-2.38.6-.96.03-1.69-.97-2.3-1.86-1.25-1.82-2.2-5.14-.92-7.39.64-1.12 1.78-1.83 3.02-1.85.94-.02 1.82.64 2.4.64.58 0 1.67-.79 2.82-.67.48.02 1.84.2 2.71 1.52-.07.04-1.62.95-1.7 2.75ZM14.5 6.9c.51-.62.85-1.48.76-2.34-.74.03-1.64.49-2.17 1.1-.48.55-.9 1.43-.78 2.27.82.06 1.67-.42 2.19-1.03Z"/></svg>;
}

export function SocialAuthButtons({ app, next }: { app: AuthApp; next: string }) {
  const [enabled] = useState({
    apple: process.env.NEXT_PUBLIC_R12_AUTH_APPLE_ENABLED === "true",
    google: process.env.NEXT_PUBLIC_R12_AUTH_GOOGLE_ENABLED === "true",
  });
  const [pending, setPending] = useState<Provider | null>(null);
  const [message, setMessage] = useState("");

  useEffect(() => {
    const cancelled = () => { setPending(null); setMessage("Sign-in was cancelled. You can try again or continue with email."); };
    window.addEventListener("r12-oauth-cancelled", cancelled);
    return () => window.removeEventListener("r12-oauth-cancelled", cancelled);
  }, []);

  const providers = (Object.keys(enabled) as Provider[]).filter(provider => enabled[provider]);
  if (!providers.length) return null;

  const signIn = async (provider: Provider) => {
    setPending(provider); setMessage("");
    const nativeHandler = (window as Window & { webkit?: { messageHandlers?: { r12Auth?: { postMessage: (payload: unknown) => void } } } }).webkit?.messageHandlers?.r12Auth;
    const redirectTo = nativeHandler
      ? nativeAuthCallbackUrl(app, next)
      : authProviderCallbackUrl(window.location.origin, app, next);
    const { data, error } = await browserSupabase().auth.signInWithOAuth({
      provider,
      options: {
        redirectTo,
        skipBrowserRedirect: true,
        scopes: provider === "apple" ? "email name" : "openid email profile",
        ...(provider === "google" ? { queryParams: { prompt: "select_account" } } : {}),
      },
    });
    if (error || !data.url) {
      setPending(null); setMessage("We couldn't start secure sign-in. Please try again or continue with email."); return;
    }
    if (nativeHandler) nativeHandler.postMessage({ url: data.url });
    else window.location.assign(data.url);
  };

  return <section className="social-auth" aria-label="Sign in options">
    <div className="social-auth-buttons">
      {providers.includes("apple") ? <button type="button" className="social-auth-button social-auth-apple" onClick={() => void signIn("apple")} disabled={pending !== null} aria-busy={pending === "apple"}><AppleMark /><span>{pending === "apple" ? "Connecting…" : "Continue with Apple"}</span></button> : null}
      {providers.includes("google") ? <button type="button" className="social-auth-button social-auth-google" onClick={() => void signIn("google")} disabled={pending !== null} aria-busy={pending === "google"}><GoogleMark /><span>{pending === "google" ? "Connecting…" : "Continue with Google"}</span></button> : null}
    </div>
    {message ? <p className="social-auth-message" role="status">{message}</p> : null}
    <div className="auth-email-divider">Or continue with email</div>
  </section>;
}
