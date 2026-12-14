"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { completeRequiredPasswordChange } from "@/app/account/required-password-change/actions";
import { AUTH_PASSWORD_MAX_LENGTH, AUTH_PASSWORD_MIN_LENGTH, authPasswordIssueMessage, validateAuthPassword } from "@/lib/auth-password-policy";
import { browserSupabase } from "@/lib/supabase-browser";
import { PasswordRequirements } from "@/components/password-requirements";

export function RequiredPasswordChangeForm() {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [message, setMessage] = useState("");
  const [complete, setComplete] = useState(false);
  const valid = validateAuthPassword(password, confirmation) === null;

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!valid || complete) return;
    startTransition(async () => {
      setMessage("");
      const result = await completeRequiredPasswordChange({ password, confirmation });
      setPassword("");
      setConfirmation("");
      if (result.ok) {
        setComplete(true);
        setMessage("Password updated. Sign in again using your new password.");
      } else if (result.code === "invalid_length" || result.code === "missing_lowercase" || result.code === "missing_uppercase" || result.code === "missing_digit" || result.code === "missing_special" || result.code === "mismatch") setMessage(authPasswordIssueMessage(result.code));
      else setMessage("The password could not be updated. Sign in again or request a new password reset.");
    });
  }

  return <form onSubmit={submit}>
    <label>New password<input type="password" autoComplete="new-password" minLength={AUTH_PASSWORD_MIN_LENGTH} maxLength={AUTH_PASSWORD_MAX_LENGTH} required value={password} onChange={event => setPassword(event.target.value)} /></label>
    <PasswordRequirements password={password} />
    <label>Confirm new password<input type="password" autoComplete="new-password" minLength={AUTH_PASSWORD_MIN_LENGTH} maxLength={AUTH_PASSWORD_MAX_LENGTH} required value={confirmation} onChange={event => setConfirmation(event.target.value)} /></label>
    {confirmation ? <p role="status" aria-live="polite">{password === confirmation ? "Passwords match." : "Passwords do not match."}</p> : null}
    <button className="primary" type="submit" disabled={!valid || pending || complete}>{pending ? "Updating password…" : complete ? "Password updated" : "Update password"}</button>
    {complete ? <button className="secondary" type="button" onClick={() => void browserSupabase().auth.signOut({ scope: "local" }).finally(() => router.replace("/account?mode=signIn"))}>Continue to sign in</button> : null}
    {message ? <p role="status" aria-live="polite">{message}</p> : null}
  </form>;
}
