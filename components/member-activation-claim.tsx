"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { requestMadhouseMemberActivationOtpAction, verifyMadhouseMemberActivationOtpAction } from "@/app/club/members/activation/actions";
import { AUTH_PASSWORD_MAX_LENGTH, AUTH_PASSWORD_MIN_LENGTH, validateAuthPassword } from "@/lib/auth-password-policy";
import { PasswordRequirements } from "@/components/password-requirements";

const TOKEN = /^[a-f0-9]{64}$/i;
type AccountType = "existing" | "new";

export function MemberActivationClaim({ invitationId, signedIn, emailVerified }: { invitationId: string; signedIn: boolean; emailVerified: boolean }) {
  const [token, setToken] = useState<string>();
  const [accountType, setAccountType] = useState<AccountType>("existing");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [requested, setRequested] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [status, setStatus] = useState<"ready" | "linked" | "staff_verification_required" | "not_accepted">("ready");

  useEffect(() => {
    const key = `r12-member-activation:${invitationId}`;
    let found = "";
    try {
      const fragment = new URLSearchParams(window.location.hash.replace(/^#/, ""));
      found = fragment.get("token") ?? "";
      if (TOKEN.test(found)) window.sessionStorage.setItem(key, found);
      else found = window.sessionStorage.getItem(key) ?? "";
      if (window.location.hash) window.history.replaceState(null, "", `${window.location.pathname}${window.location.search}`);
    } catch { found = ""; }
    if (TOKEN.test(found)) {
      const timer = window.setTimeout(() => setToken(found), 0);
      return () => window.clearTimeout(timer);
    }
  }, [invitationId]);

  async function sendCode() {
    if (!token) return;
    setBusy(true); setMessage("");
    const result = await requestMadhouseMemberActivationOtpAction({ invitationId, token, accountType, ...(accountType === "new" ? { password } : {}) });
    setBusy(false);
    if (!result.ok) { setMessage(result.error); return; }
    setRequested(true);
    setMessage("If this invitation is valid, a six-digit code has been sent to the email address on it. Check your inbox and spam folder.");
  }

  async function verifyCode(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!token) return;
    setBusy(true); setMessage("");
    const result = await verifyMadhouseMemberActivationOtpAction({ invitationId, token, accountType, code });
    setBusy(false);
    if (result.ok) {
      try { window.sessionStorage.removeItem(`r12-member-activation:${invitationId}`); } catch {}
      setStatus("linked");
    } else if (result.state === "staff_verification_required") setStatus("staff_verification_required");
    else if (result.state === "account_mismatch") setMessage("You are signed in to a different R12 account. Sign out, reopen this invitation and request a new code.");
    else if (result.state === "invalid_code") setMessage("That code is invalid or expired. Request a new code and try again.");
    else { setStatus("not_accepted"); }
  }

  if (status === "linked") return <div role="status"><h2>Your existing membership is connected</h2><p>Your membership and its history have been retained. No payment was requested or taken.</p><Link className="primary" href="/member-hub">Open R12 Member</Link></div>;
  if (status === "staff_verification_required") return <div role="alert"><h2>Madhouse staff need to verify your details</h2><p>We could not safely connect this invitation to one unambiguous member record. Your existing membership has not been changed. Please contact Madhouse staff.</p></div>;
  if (status === "not_accepted") return <div role="alert"><h2>This invitation could not be accepted</h2><p>It may have expired, already been used by another account, or belong to a different verified email. Reopen the original invitation or contact Madhouse staff.</p></div>;

  return <div>
    <h2>Activate your existing membership</h2>
    <p>We’ll email a six-digit code to the address on this invitation. Verify it to connect your existing membership. This does not create another membership, require payment, change your billing arrangements or ask you to accept new terms.</p>
    {!token ? <p role="alert">Open this page from the invitation email on the same device and browser to continue.</p> : <>
      <fieldset disabled={busy || requested}>
        <legend>Choose your R12 account</legend>
        <label><input type="radio" name="account" checked={accountType === "existing"} onChange={() => setAccountType("existing")} /> I already have an R12 account</label>
        <label><input type="radio" name="account" checked={accountType === "new"} onChange={() => setAccountType("new")} /> I need to create an R12 account</label>
      </fieldset>
      {accountType === "new" && !requested ? <><label>Choose an R12 password<input type="password" autoComplete="new-password" minLength={AUTH_PASSWORD_MIN_LENGTH} maxLength={AUTH_PASSWORD_MAX_LENGTH} value={password} onChange={event => setPassword(event.target.value)} /></label><PasswordRequirements password={password} /></> : null}
      {!requested ? <button className="primary" type="button" disabled={busy || (accountType === "new" && validateAuthPassword(password) !== null)} onClick={() => void sendCode()}>{busy ? "Sending code…" : "Email me a six-digit code"}</button> : <form onSubmit={verifyCode}>
        <label htmlFor="activation-code">Six-digit code</label>
        <input id="activation-code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} value={code} onChange={event => setCode(event.target.value.replace(/\D/g, "").slice(0, 6))} required />
        <button className="primary" type="submit" disabled={busy || code.length !== 6}>{busy ? "Verifying…" : "Verify and connect membership"}</button>
        <button className="secondary" type="button" disabled={busy} onClick={() => { setRequested(false); setCode(""); setMessage(""); }}>{busy ? "Please wait…" : "Request another code"}</button>
      </form>}
    </>}
    {message ? <p role="status" aria-live="polite">{message}</p> : null}
    {signedIn && !emailVerified ? <p className="muted">Your R12 account also needs a verified email. The invitation code confirms the address on the invitation; R12 will still require the account email to match.</p> : null}
  </div>;
}
