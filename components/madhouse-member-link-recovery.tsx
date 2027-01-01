"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";

async function post(path: string, body: Record<string, string>) {
  const response = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), cache: "no-store" });
  const value = await response.json().catch(() => ({})) as { ok?: boolean; message?: string; error?: string };
  return { response, value };
}

export function MadhouseMemberLinkRecovery() {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [requested, setRequested] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [pending, startTransition] = useTransition();

  function requestCode() {
    setError(""); setMessage("");
    startTransition(async () => {
      const result = await post("/api/member/account-link-recovery/start", { originalEmail: email });
      if (!result.response.ok) { setError(result.value.error || "We couldn’t start secure linking. Ask Madhouse reception for help."); return; }
      setRequested(true);
      setMessage(result.value.message || "If we found one safe match, a code was sent to the membership email.");
    });
  }

  function verifyCode() {
    setError(""); setMessage("");
    startTransition(async () => {
      const result = await post("/api/member/account-link-recovery/verify", { originalEmail: email, code });
      if (!result.response.ok || !result.value.ok) { setError(result.value.error || "That code could not be verified."); return; }
      setMessage("Your existing Madhouse membership is linked. Refreshing your member area…");
      router.replace("/member-hub");
      router.refresh();
    });
  }

  return <section className="member-link-recovery" aria-labelledby="member-link-recovery-title">
    <h3 id="member-link-recovery-title">Use your original membership email</h3>
    <p className="muted">If you signed in with Apple, Google, or a different email, enter the email Madhouse has on your membership. We’ll send a one-time code there without changing your contact details.</p>
    <label htmlFor="member-link-original-email">Membership email</label>
    <input id="member-link-original-email" type="email" inputMode="email" autoComplete="email" autoCapitalize="none" spellCheck={false} maxLength={254} value={email} onChange={event => setEmail(event.target.value)} />
    {!requested ? <button className="secondary" type="button" disabled={pending || !email.trim()} onClick={requestCode}>{pending ? "Checking…" : "Send verification code"}</button> : <>
      <label htmlFor="member-link-code">Eight-digit verification code</label>
      <input id="member-link-code" type="text" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{8}" maxLength={8} value={code} onChange={event => setCode(event.target.value.replace(/\D/g, "").slice(0, 8))} />
      <div className="member-link-recovery-actions"><button className="primary" type="button" disabled={pending || code.length !== 8} onClick={verifyCode}>{pending ? "Verifying…" : "Link existing membership"}</button><button className="secondary" type="button" disabled={pending || !email.trim()} onClick={requestCode}>Send another code</button></div>
    </>}
    {message ? <p role="status" className="muted">{message}</p> : null}
    {error ? <p role="alert" className="error-text">{error}</p> : null}
  </section>;
}
