"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { AuthBrand } from "@/components/auth-brand";
import { browserSupabase } from "@/lib/supabase-browser";
import { authCallbackUrl } from "@/lib/auth-return";
import { authAccountHref, authApps, type AuthApp } from "@/lib/auth-app";

function maskEmail(value: string) {
  const [name, domain] = value.split("@");
  if (!name || !domain) return "your email address";
  return `${name.length < 3 ? `${name[0] ?? "•"}•` : `${name.slice(0, 2)}•••`}@${domain}`;
}

const RESEND_COOLDOWN_SECONDS = 60;

export default function VerifyAccountClient({ app, next, initialEmail = "" }: { app: AuthApp; next: string; initialEmail?: string }) {
  const [email, setEmail] = useState(initialEmail);
  const [code, setCode] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [secondsUntilResend, setSecondsUntilResend] = useState(0);
  const [cooldownLoaded, setCooldownLoaded] = useState(false);
  const [verified, setVerified] = useState(false);
  const isStaff = next.startsWith("/club/staff/claim");
  const isMemberLink = next === "/member-hub/link";

  useEffect(() => {
    const timer = window.setTimeout(() => {
      try {
        setEmail(initialEmail || window.sessionStorage.getItem("r12.pending-auth-email") || "");
        const sentAt = Number(window.sessionStorage.getItem("r12.pending-auth-code-sent-at") ?? 0);
        setSecondsUntilResend(Math.max(0, RESEND_COOLDOWN_SECONDS - Math.floor((Date.now() - sentAt) / 1000)));
      } catch { setEmail(initialEmail); }
      setCooldownLoaded(true);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [initialEmail]);

  useEffect(() => {
    if (secondsUntilResend <= 0) return;
    const timer = window.setTimeout(() => setSecondsUntilResend(value => Math.max(0, value - 1)), 1000);
    return () => window.clearTimeout(timer);
  }, [secondsUntilResend]);

  const verify = async () => {
    if (!email || !/^\d{6}$/.test(code)) { setMessage("Enter the six-digit code from your R12 email."); return; }
    setBusy(true); setMessage("");
    const { data, error } = await browserSupabase().auth.verifyOtp({ email, token: code, type: "signup" });
    if (error || !data.user?.email_confirmed_at || !data.session) {
      setBusy(false);
      setMessage("That code is invalid or has expired. Check the latest email or request a new code.");
      return;
    }
    try {
      window.sessionStorage.removeItem("r12.pending-auth-email");
      window.sessionStorage.removeItem("r12.pending-auth-code-sent-at");
    } catch {}
    setVerified(true);
    setMessage("Your email is verified. Continuing securely…");
    window.location.replace(next);
  };

  const resend = async () => {
    if (!email) { setMessage("Return to account creation, enter your email, and request another verification code."); return; }
    if (!cooldownLoaded || secondsUntilResend > 0) return;
    setBusy(true); setMessage("");
    const { error } = await browserSupabase().auth.resend({ type: "signup", email, options: { emailRedirectTo: authCallbackUrl(window.location.origin, next, app) } });
    setBusy(false);
    if (error) { setMessage("We couldn’t send a new verification code. Wait a little and try again, or sign in if your email is already verified."); return; }
    try { window.sessionStorage.setItem("r12.pending-auth-code-sent-at", String(Date.now())); } catch {}
    setSecondsUntilResend(RESEND_COOLDOWN_SECONDS);
    setMessage("If this address has a pending R12 signup, a fresh six-digit code is on its way.");
  };

  return <main className={`legal-page account-page auth-page verification-page auth-product-page auth-product-page-${app}`}>
    <AuthBrand app={app} />
    <p className="eyebrow">{authApps[app].eyebrow}</p>
    <h1>{verified ? "Email verified" : "Check your email"}</h1>
    <p className="verification-copy">We’ve sent a six-digit verification code to:</p>
    <strong className="verification-email">{email ? maskEmail(email) : "the email address you entered"}</strong>
    <p className="verification-copy">Enter the code here to verify your address. {isStaff ? "Your Club staff access is waiting; once verified, we’ll bring you straight back to finish activating it." : isMemberLink ? "Once verified, we’ll return you to link your existing membership." : `Once verified, continue in ${authApps[app].name}.`}</p>
    <p className="muted">If it’s not in your inbox, check your junk or spam folder.</p>
    {!verified ? <>
      <label htmlFor="signup-otp">Six-digit code</label>
      <input id="signup-otp" name="token" type="text" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} value={code} onChange={event => setCode(event.target.value.replace(/\D/g, "").slice(0, 6))} aria-describedby="signup-otp-help" />
      <p id="signup-otp-help" className="muted">The code expires. If it does, request a new one.</p>
      <button className="primary" type="button" disabled={busy || code.length !== 6} onClick={() => void verify()}>{busy ? "Verifying…" : "Verify email"}</button>
      <button className="secondary" type="button" disabled={busy || !cooldownLoaded || secondsUntilResend > 0} onClick={() => void resend()}>{busy ? "Working…" : secondsUntilResend > 0 ? `Resend code in ${secondsUntilResend}s` : "Resend verification code"}</button>
    </> : null}
    {message ? <p role="status" className="verification-status">{message}</p> : null}
    <Link className="verification-back" href={`${authAccountHref(app, "signUp", next)}&email=${encodeURIComponent(email)}`}>Change email address</Link>
    <Link className="verification-back" href={authAccountHref(app, "signIn", next)}>Already verified? Sign in</Link>
    <p className="verification-footer">You can close this screen after verifying your email.</p>
  </main>;
}
