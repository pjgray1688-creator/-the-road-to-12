"use client";

import { useState, useTransition } from "react";
import { activateExistingMemberStripeRecurringAction, createExistingMemberCardSetupAction, createExistingMemberObligationPaymentLinkAction, emailExistingMemberStripeSetupAction } from "@/app/club/members/stripe-payments/actions";
import styles from "@/components/club-member-management.module.css";

type Obligation = { id: string; membership_id?: string; amount_minor: number; currency: string; state: string; next_due_at: string };
const money = (minor: number, currency: string) => new Intl.NumberFormat("en-GB", { style: "currency", currency: currency || "GBP" }).format(minor / 100);

export function ClubExistingMemberStripePayments({ organisationId, customerId, membershipId, activeMembership, lifetime, obligations, canManage, canTakePayment, allowSetup = true }: {
  organisationId: string; customerId: string; membershipId: string; activeMembership: boolean; lifetime: boolean;
  obligations: Obligation[]; canManage: boolean; canTakePayment: boolean; allowSetup?: boolean;
}) {
  const [pending, startTransition] = useTransition(); const [url, setUrl] = useState(""); const [flowId, setFlowId] = useState("");
  const [evidence, setEvidence] = useState(""); const [message, setMessage] = useState("");
  const relevant = obligations.filter(row => row.membership_id === membershipId && ["due", "failed", "grace", "overdue", "retry_scheduled"].includes(row.state));
  if (!canManage) return null;
  const run = (operation: () => Promise<{ ok: boolean; error?: string; message?: string; url?: string; flowId?: string }>) => startTransition(async () => {
    setMessage(""); const result = await operation();
    if (!result.ok) { setMessage(result.error ?? "This payment action could not be completed."); return; }
    if (result.url) setUrl(result.url); if (result.flowId) setFlowId(result.flowId); setMessage(result.message ?? "Payment request staged.");
  });
  return <section aria-label="Existing membership payment options" className={styles.stripePayments}>
    <strong>Existing membership payment options</strong>
    {allowSetup && canManage && activeMembership && !lifetime ? <div className={styles.stripeActions}>
      <p className="muted">A member can securely authorise a card here in the gym or using a remote link. Card authorisation does not activate recurring billing. The member must complete the Stripe page themselves.</p>
      <button type="button" className="secondary" disabled={pending} onClick={() => run(() => createExistingMemberCardSetupAction({ organisationId, membershipId, customerId, idempotencyKey: crypto.randomUUID() }))}>{pending ? "Preparing…" : "Create Stripe card setup link"}</button>
      {url ? <div><p><a href={url} target="_blank" rel="noreferrer">Open secure Stripe authorisation</a></p><button className="secondary" type="button" onClick={() => { void navigator.clipboard?.writeText(url); setMessage("Secure link copied for the member."); }}>Copy member link</button><button className="secondary" type="button" disabled={pending || !flowId} onClick={() => run(() => emailExistingMemberStripeSetupAction({ organisationId, flowId }))}>Email setup link</button>
        <label>Verified old collection stop and cutoff evidence<textarea value={evidence} onChange={event => setEvidence(event.target.value)} maxLength={500} rows={2} placeholder="Record the confirmed provider cancellation and final collection cutoff" /></label>
        <button className="secondary" type="button" disabled={pending || evidence.trim().length < 10 || !flowId} onClick={() => run(() => activateExistingMemberStripeRecurringAction({ organisationId, flowId, collectionStopEvidence: evidence }))}>Activate recurring Stripe billing</button>
      </div> : null}
    </div> : null}
    {canTakePayment && relevant.map(row => <div className={styles.stripeActions} key={row.id}>
      <p className="muted">One-off payment for this existing obligation: {money(row.amount_minor, row.currency)} · due {new Date(row.next_due_at).toLocaleDateString("en-GB")}. This will not change the membership or its agreed recurring terms.</p>
      <label>Collection overlap check<textarea value={evidence} onChange={event => setEvidence(event.target.value)} maxLength={500} rows={2} placeholder="Confirm no pending Stripe, GoCardless or Club Manager collection overlaps" /></label>
      <button type="button" className="secondary" disabled={pending || evidence.trim().length < 10} onClick={() => run(() => createExistingMemberObligationPaymentLinkAction({ organisationId, membershipId, customerId, obligationId: row.id, collectionClearEvidence: evidence, idempotencyKey: crypto.randomUUID() }))}>Create one-off payment link</button>
      {url ? <p><a href={url} target="_blank" rel="noreferrer">Open secure one-off payment link</a> <button className="secondary" type="button" onClick={() => { void navigator.clipboard?.writeText(url); setMessage("Secure link copied for the member."); }}>Copy link</button></p> : null}
    </div>)}
    {message ? <p role="status" className="muted">{message}</p> : null}
  </section>;
}
