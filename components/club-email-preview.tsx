"use client";

import { useState, useTransition } from "react";
import { sendMadhouseApparelEmailVerificationTest, sendStaffEmailPreviewTest } from "@/app/club/staff/email-actions";

type Sample = "staff_owner" | "staff_coach" | "member_activation" | "madhouse_member_invitation" | "madhouse_join_welcome";
type Preview = { fromName: string; fromAddress: string; subject: string; destinationType: string; agreementDelivery?: string; testPreview: boolean; text: string; html: string };

export function ClubEmailPreview({ organisationId, previews }: { organisationId: string; previews: Record<Sample, Preview> }) {
  const [sample, setSample] = useState<Sample>("madhouse_member_invitation");
  const [recipient, setRecipient] = useState("");
  const [message, setMessage] = useState("");
  const [apparelMessage, setApparelMessage] = useState("");
  const [pending, startTransition] = useTransition();
  const preview = previews[sample];
  return <div className="club-list">
    <label>Message preview<select value={sample} onChange={event => setSample(event.target.value as Sample)}><option value="madhouse_member_invitation">Madhouse — existing member invitation</option><option value="madhouse_join_welcome">Madhouse — new member welcome</option><option value="member_activation">Member activation notice</option><option value="staff_owner">Staff — Owner</option><option value="staff_coach">Staff — PT / Coach</option></select></label>
    <p><strong>From name:</strong> {preview.fromName}<br /><strong>From address:</strong> {preview.fromAddress}<br /><strong>Subject:</strong> {preview.subject}<br /><strong>CTA destination:</strong> {preview.destinationType}<br /><strong>Preview:</strong> {preview.testPreview ? "Test preview — example data only" : "Live template"}</p>
    {preview.agreementDelivery ? <p role="note">{preview.agreementDelivery}</p> : null}
    <h2>Email preview</h2><iframe title="Rendered R12 email preview" sandbox="" srcDoc={preview.html} style={{ width: "100%", minHeight: 520, border: "1px solid #443b50", borderRadius: 12, background: "white" }} />
    <details><summary>Plain-text version</summary><pre style={{ whiteSpace: "pre-wrap" }}>{preview.text}</pre></details>
    <form onSubmit={event => { event.preventDefault(); startTransition(async () => { const result = await sendStaffEmailPreviewTest({ organisationId, sample, recipient }); setMessage(result.ok ? `${result.message} ${result.from} · ${result.subject}` : result.error ?? "Test email could not be sent."); }); }}>
      <label>Send clearly marked test email to an allowlisted address<input type="email" required value={recipient} onChange={event => setRecipient(event.target.value)} autoComplete="email" /></label>
      <button className="secondary" type="submit" disabled={pending}>{pending ? "Sending…" : "Send test email"}</button>
    </form>
    {message ? <p role="status">{message}</p> : null}
    <p className="muted">Previews use example data only. This page does not create a staff grant, member record or notification outbox item. Test delivery is restricted to R12_EMAIL_TEST_RECIPIENTS.</p>
    <section aria-labelledby="apparel-smtp-test-title" style={{ marginTop: 28, paddingTop: 20, borderTop: "1px solid #443b50" }}>
      <h2 id="apparel-smtp-test-title">Madhouse Apparel sender test</h2>
      <p>This sends one clearly marked SMTP test message to <strong>contact@madhousegym.online</strong>. It creates no order, payment or notification outbox entry.</p>
      <button className="secondary" type="button" disabled={pending} onClick={() => startTransition(async () => {
        const result = await sendMadhouseApparelEmailVerificationTest({ organisationId });
        setApparelMessage(result.ok ? result.message : result.error ?? "Test email could not be sent.");
      })}>{pending ? "Sending…" : "Send Madhouse Apparel test email"}</button>
      {apparelMessage ? <p role="status">{apparelMessage}</p> : null}
      <p className="muted">Live Madhouse order emails remain blocked until this real delivery test succeeds and the sender verification gate is deliberately enabled.</p>
    </section>
  </div>;
}
