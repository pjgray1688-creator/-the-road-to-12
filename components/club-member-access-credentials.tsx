"use client";

import { useState, useTransition } from "react";
import { revealMemberAccessCredentialsAction } from "@/app/club/members/actions";
import styles from "@/components/club-member-profile-layout.module.css";

export function ClubMemberAccessCredentials({ organisationId, customerId }: { organisationId: string; customerId: string }) {
  const [credentials, setCredentials] = useState<{ pin?: string | null; qr?: string | null }>();
  const [error, setError] = useState("");
  const [pending, startTransition] = useTransition();
  const reveal = () => startTransition(async () => {
    setError("");
    const result = await revealMemberAccessCredentialsAction({ organisationId, customerId });
    if (!result.ok) { setCredentials(undefined); setError(result.error); return; }
    setCredentials({ pin: result.pin, qr: result.qr });
  });
  return <section aria-label="Existing member access credentials" className={styles.accessCredentials}>
    <strong>Member access credentials</strong>
    <p className="muted">Credential validity is separate from physical door operation.</p>
    {!credentials ? <button type="button" className="secondary" disabled={pending} onClick={reveal}>{pending ? "Retrieving…" : "Show existing PIN and QR"}</button> : <div className={styles.credentialValues}><span>PIN<code>{credentials.pin ?? "No active PIN issued"}</code></span><span>QR<code>{credentials.qr ?? "No active QR issued"}</code></span><button type="button" className="text-button" onClick={() => setCredentials(undefined)}>Hide</button></div>}
    {error ? <p role="alert">{error}</p> : null}
  </section>;
}
