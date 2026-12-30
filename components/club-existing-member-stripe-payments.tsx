"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { activateExistingMemberStripeRecurringAction, createExistingMemberCardSetupAction, createExistingMemberObligationPaymentLinkAction, emailExistingMemberStripeSetupAction, replaceExistingMemberStripePaymentMethodAction } from "@/app/club/members/stripe-payments/actions";
import { paymentSetupEmailLabel } from "@/lib/club-payment-setup-status";
import styles from "@/components/club-member-management.module.css";

type Obligation = { id: string; membership_id?: string; amount_minor: number; currency: string; state: string; next_due_at: string };
export type ExistingMemberStripeFlow = {
  id: string; membership_id: string; state: string; action_kind: string; amount_minor: number; currency: string;
  frequency: string; next_due_at: string; checkout_url?: string | null; payment_method_type?: string | null;
  card_brand?: string | null; card_last4?: string | null; card_exp_month?: number | null; card_exp_year?: number | null;
  email_delivery_state?: string | null; email_sent_at?: string | null; email_last_attempt_at?: string | null;
  email_attempts?: number | null; email_failure_message?: string | null; created_at?: string; updated_at?: string;
};
export type ExistingMemberBillingArrangement = {
  amount_minor?: number; currency?: string; frequency?: string; next_due_at?: string; state?: string;
  provider_type?: string; payment_method_family?: string; provider_subscription_reference?: string | null;
  stripe_account_id?: string | null; stripe_merchant_entity?: string | null; provider_authority_state?: string;
  collection_status?: string; collection_control?: string; provider_payment_method_reference?: string | null;
};
const money = (minor: number, currency: string) => new Intl.NumberFormat("en-GB", { style: "currency", currency: currency || "GBP" }).format(minor / 100);
const date = (value?: string) => value ? new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeZone: "Europe/London" }).format(new Date(value)) : "not set";
const cadence = (frequency?: string) => ({ weekly: "weekly", monthly: "monthly", quarterly: "every 3 months", annual: "annually" }[frequency ?? ""] ?? "billing frequency unavailable");
const flowLabel = (state: string) => ({ pending: "Waiting for member authorisation", method_authorized: "Card authorised · staff review required", subscription_pending: "Recurring billing confirmation pending", active: "Active recurring arrangement", replaced: "Replaced by a newer card", expired: "Link expired · safe to retry", failed: "Authorisation cancelled · safe to retry", cancelled: "Cancelled" }[state] ?? "Status unavailable");
const brandLabel = (value?: string | null) => value ? value === "amex" ? "American Express" : value.charAt(0).toUpperCase() + value.slice(1) : "Card";

export function ClubExistingMemberStripePayments({ organisationId, customerId, membershipId, activeMembership, lifetime, obligations, canManage, canTakePayment, allowSetup = true, allowSyntheticHandover = false, arrangement, setupFlows = [] }: {
  organisationId: string; customerId: string; membershipId: string; activeMembership: boolean; lifetime: boolean;
  obligations: Obligation[]; canManage: boolean; canTakePayment: boolean; allowSetup?: boolean; allowSyntheticHandover?: boolean;
  arrangement?: ExistingMemberBillingArrangement | null; setupFlows?: ExistingMemberStripeFlow[];
}) {
  const [pending, startTransition] = useTransition(); const [openLink, setOpenLink] = useState<{ url: string; flowId: string } | null>(null);
  const [evidence, setEvidence] = useState(""); const [termsConfirmed, setTermsConfirmed] = useState(false); const [message, setMessage] = useState("");
  const router = useRouter();
  const relevant = obligations.filter(row => row.membership_id === membershipId && ["due", "failed", "grace", "overdue", "retry_scheduled"].includes(row.state));
  const flows = setupFlows.filter(flow => flow.membership_id === membershipId && flow.action_kind === "card_setup");
  const currentFlow = flows.find(flow => ["active", "subscription_pending"].includes(flow.state));
  const latestAuthorized = flows.find(flow => flow.state === "method_authorized");
  const pendingFlow = flows.find(flow => flow.state === "pending");
  const lastSetupEmail = flows.find(flow => flow.email_delivery_state);
  const hasTerms = Number.isSafeInteger(arrangement?.amount_minor) && Number(arrangement?.amount_minor) > 0 && Boolean(arrangement?.currency && arrangement.frequency && arrangement.next_due_at);
  const r12StripeActive = arrangement?.provider_type === "stripe" && arrangement.stripe_merchant_entity === "madhouse_franchise"
    && arrangement.provider_authority_state === "active" && arrangement.collection_status === "ready"
    && arrangement.collection_control === "r12" && Boolean(arrangement.provider_subscription_reference);
  const shouldPoll = flows.some(flow => flow.state === "pending" || flow.state === "subscription_pending");
  const [useSyntheticHandover, setUseSyntheticHandover] = useState(false);
  useEffect(() => {
    if (!shouldPoll) return;
    const timer = window.setInterval(() => router.refresh(), 8000);
    return () => window.clearInterval(timer);
  }, [shouldPoll, router]);
  if (!canManage) return null;
  const run = (operation: () => Promise<{ ok: boolean; error?: string; message?: string; url?: string; flowId?: string }>, onSuccess?: () => void) => startTransition(async () => {
    setMessage(""); const result = await operation();
    if (!result.ok) { setMessage(result.error ?? "This payment action could not be completed."); return; }
    if (result.url && result.flowId) setOpenLink({ url: result.url, flowId: result.flowId });
    setMessage(result.message ?? "Payment request staged."); onSuccess?.(); router.refresh();
  });
  async function shareLink(url: string) {
    try {
      if (navigator.share) await navigator.share({ title: "Secure card authorisation", text: "Use this secure Stripe page to save a card for the existing membership.", url });
      else { await navigator.clipboard.writeText(url); setMessage("The complete secure Stripe link was copied. Share it only with the member."); }
    } catch (error) { if (error instanceof Error && error.name !== "AbortError") setMessage("The link could not be shared. Use Copy secure link instead."); }
  }
  const displayedLink = openLink ?? (pendingFlow?.checkout_url ? { url: pendingFlow.checkout_url, flowId: pendingFlow.id } : null);
  return <section aria-label="Existing membership payment options" className={styles.stripePayments}>
    <div className={styles.stripePaymentsHeading}><strong>Membership payments</strong><span className={styles.stripeStatus}>{r12StripeActive ? "Stripe billing active" : arrangement?.state ? `Collection · ${arrangement.state.replaceAll("_", " ")}` : "No active collection"}</span></div>
    {arrangement && hasTerms ? <div className={styles.stripeTerms} aria-label="Agreed recurring billing terms">
      <span><small>Membership amount</small><strong>{money(Number(arrangement.amount_minor), arrangement.currency!)}</strong></span>
      <span><small>Frequency</small><strong>{cadence(arrangement.frequency)}</strong></span>
      <span><small>Next collection</small><strong>{date(arrangement.next_due_at)}</strong></span>
      {arrangement.provider_subscription_reference ? <span><small>Collection status</small><strong>{arrangement.collection_status === "ready" ? "Ready" : arrangement.collection_status?.replaceAll("_", " ") ?? "Needs review"}</strong></span> : null}
    </div> : null}
    {currentFlow?.card_last4 ? <div className={styles.stripeCard} aria-label="Saved payment method">
      <span>{brandLabel(currentFlow.card_brand)} ending {currentFlow.card_last4}<small>Expires {String(currentFlow.card_exp_month).padStart(2, "0")}/{currentFlow.card_exp_year}</small></span>
      <strong>{flowLabel(currentFlow.state)}</strong>
    </div> : latestAuthorized?.card_last4 ? <div className={styles.stripeCard} aria-label="Authorised payment method">
      <span>{brandLabel(latestAuthorized.card_brand)} ending {latestAuthorized.card_last4}<small>Expires {String(latestAuthorized.card_exp_month).padStart(2, "0")}/{latestAuthorized.card_exp_year}</small></span>
      <strong>{flowLabel(latestAuthorized.state)}</strong>
    </div> : null}
    {currentFlow && latestAuthorized?.card_last4 ? <div className={styles.stripeCard} aria-label="Newly authorised replacement payment method">
      <span>New {brandLabel(latestAuthorized.card_brand)} ending {latestAuthorized.card_last4}<small>Expires {String(latestAuthorized.card_exp_month).padStart(2, "0")}/{latestAuthorized.card_exp_year}</small></span>
      <strong>Authorised · not applied yet</strong>
    </div> : null}
    {allowSetup && activeMembership && !lifetime ? <div className={styles.stripeActions}>
      <p className="muted">The member enters card details directly with Stripe. Saving a card does not charge it or start recurring collections.</p>
      {hasTerms ? <label className={styles.termsConfirm}><input type="checkbox" checked={termsConfirmed} onChange={event => setTermsConfirmed(event.target.checked)} />I confirm the amount, frequency and next collection date shown above are the agreed membership terms.</label> : <p className="muted" role="alert">Verified recurring billing terms are required before a card can be authorised.</p>}
      <button type="button" className="secondary" disabled={pending || !hasTerms || !termsConfirmed} onClick={() => { setTermsConfirmed(false); run(() => createExistingMemberCardSetupAction({ organisationId, membershipId, customerId, idempotencyKey: crypto.randomUUID(), confirmBillingTerms: true })); }}>{pending ? "Preparing secure authorisation…" : currentFlow || latestAuthorized ? "Add or replace payment method" : "Set up recurring payment"}</button>
      {displayedLink ? <div className={styles.paymentLink}>
        <p>Share this complete Stripe authorisation link with the member. It expires automatically; an expired or abandoned attempt can be retried.</p>
        <a href={displayedLink.url} target="_blank" rel="noreferrer">Open Stripe authorisation</a>
        <div className={styles.actions}><button className="secondary" type="button" onClick={() => { void navigator.clipboard?.writeText(displayedLink.url).then(() => setMessage("The complete secure Stripe link was copied. Share it only with the member."), () => setMessage("Copy failed. Open the Stripe page and use its address bar to share the link securely.")); }}>Copy secure link</button><button className="secondary" type="button" onClick={() => void shareLink(displayedLink.url)}>Share with member</button><button className="secondary" type="button" disabled={pending} onClick={() => run(() => emailExistingMemberStripeSetupAction({ organisationId, flowId: displayedLink.flowId }))}>Email link</button></div>
      </div> : null}
      {lastSetupEmail ? <p role={lastSetupEmail.email_delivery_state === "failed" ? "alert" : "status"} className="muted">Setup email: {paymentSetupEmailLabel(lastSetupEmail.email_delivery_state)}{lastSetupEmail.email_sent_at ? ` · ${date(lastSetupEmail.email_sent_at)}` : ""}{lastSetupEmail.email_delivery_state === "failed" ? " · Retry only after checking the member’s address and payment flow." : ""}</p> : null}
      {pendingFlow && !displayedLink ? <p role="status" className="muted">{flowLabel(pendingFlow.state)}. The member profile will update automatically when Stripe confirms the card.</p> : null}
      {flows.filter(flow => ["expired", "failed"].includes(flow.state)).slice(0, 2).map(flow => <p key={flow.id} className="muted">{flowLabel(flow.state)}. Create a fresh link to retry; previous authorisation links cannot be reused.</p>)}
      {latestAuthorized ? <div className={styles.handoverActions}>
        {r12StripeActive ? <>
          <p className="muted">This will replace the saved card on the current R12 Stripe subscription. It will not create a subscription, change the agreed terms or collect money.</p>
          <button type="button" className="secondary" disabled={pending} onClick={() => run(() => replaceExistingMemberStripePaymentMethodAction({ organisationId, flowId: latestAuthorized.id }))}>{pending ? "Updating card…" : "Use this card for existing Stripe billing"}</button>
        </> : <>
          <label>Collection handover evidence<textarea value={evidence} onChange={event => setEvidence(event.target.value)} maxLength={500} rows={2} placeholder="Record the confirmed external collection stop and cutoff. For an isolated test, label it explicitly as synthetic test evidence." /></label>
          {allowSyntheticHandover ? <label className={styles.termsConfirm}><input type="checkbox" checked={useSyntheticHandover} onChange={event => { setUseSyntheticHandover(event.target.checked); setEvidence(event.target.checked ? "SYNTHETIC ACCEPTANCE ONLY — isolated Launch Testing fixture; no external collection exists, no genuine Club Manager evidence is represented, and no payment was submitted." : ""); }} />Use isolated synthetic handover evidence for this Launch Testing fixture only</label> : null}
          <p className="muted">The first collection date remains {date(latestAuthorized.next_due_at)}. Stripe billing will be scheduled for that date; no payment will be taken now.</p>
          <button className="secondary" type="button" disabled={pending || evidence.trim().length < 10 || (allowSyntheticHandover && !useSyntheticHandover)} onClick={() => run(() => activateExistingMemberStripeRecurringAction({ organisationId, flowId: latestAuthorized.id, collectionStopEvidence: evidence, syntheticTest: useSyntheticHandover }))}>{pending ? "Scheduling recurring billing…" : "Activate recurring billing"}</button>
        </>}
      </div> : null}
      {currentFlow?.state === "subscription_pending" ? <p role="status" className="muted">Stripe accepted the recurring arrangement request. Waiting for its signed confirmation; no collection will occur before the displayed next date.</p> : null}
    </div> : null}
    {canTakePayment && relevant.map(row => <div className={styles.stripeActions} key={row.id}>
      <p className="muted">One-off payment for this existing obligation: {money(row.amount_minor, row.currency)} · due {date(row.next_due_at)}. This will not change the membership or its agreed recurring terms.</p>
      <label>Collection overlap check<textarea value={evidence} onChange={event => setEvidence(event.target.value)} maxLength={500} rows={2} placeholder="Confirm no pending Stripe, GoCardless or Club Manager collection overlaps" /></label>
      <button type="button" className="secondary" disabled={pending || evidence.trim().length < 10} onClick={() => run(() => createExistingMemberObligationPaymentLinkAction({ organisationId, membershipId, customerId, obligationId: row.id, collectionClearEvidence: evidence, idempotencyKey: crypto.randomUUID() }))}>Create one-off payment link</button>
    </div>)}
    {flows.filter(flow => flow.id !== currentFlow?.id && flow.id !== latestAuthorized?.id).slice(0, 3).map(flow => <p className={styles.flowHistory} key={flow.id}>{flowLabel(flow.state)} · {money(flow.amount_minor, flow.currency)} {cadence(flow.frequency)} · next {date(flow.next_due_at)}</p>)}
    {message ? <p role="status" className="muted">{message}</p> : null}
  </section>;
}
