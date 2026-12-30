"use client";

import { useState, useTransition } from "react";
import {
  activateMyExistingMemberStripeRecurringAction,
  createExistingMemberCardSetupAction,
  replaceExistingMemberStripePaymentMethodAction,
} from "@/app/club/members/stripe-payments/actions";

type Billing = { amount_minor: number; currency: string; frequency: string; next_due_at: string; provider_authority_state?: string; collection_status?: string };
type SavedCard = { id?: string; state: string; checkout_url?: string; card_brand?: string; card_last4?: string; card_exp_month?: number; card_exp_year?: number };
const money = (minor: number, currency: string) => new Intl.NumberFormat("en-GB", { style: "currency", currency }).format(minor / 100);

export function MemberStripePaymentMethod({ organisationId, membershipId, customerId, currentProvider, billing, canSetup, canReplace, canStartRecurring, flows = [], flowUnavailable = false }: {
  organisationId: string; membershipId: string; customerId: string; currentProvider: string; billing: Billing;
  canSetup: boolean; canReplace: boolean; canStartRecurring: boolean; flows?: SavedCard[]; flowUnavailable?: boolean;
}) {
  const [pending, start] = useTransition();
  const [url, setUrl] = useState("");
  const [message, setMessage] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const next = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", dateStyle: "medium" }).format(new Date(billing.next_due_at));
  const existingCard = flows.find(flow => flow.card_last4 && ["method_authorized", "subscription_pending", "active", "replaced"].includes(flow.state));
  const brand = existingCard?.card_brand ? existingCard.card_brand === "amex" ? "American Express" : `${existingCard.card_brand[0].toUpperCase()}${existingCard.card_brand.slice(1)}` : "Card";
  const providerLabel = currentProvider === "gocardless" ? "GoCardless Direct Debit" : currentProvider === "stripe" ? "Stripe card" : currentProvider === "direct_debit" ? "Direct Debit" : "Cash or manually managed";
  const authorisedFlow = flows.find(flow => flow.state === "method_authorized" && flow.id);
  const pendingFlow = flows.find(flow => flow.state === "pending" && flow.checkout_url);

  function run(action: () => Promise<{ ok: boolean; url?: string; flowId?: string; message?: string; error?: string }>) {
    start(async () => {
      setMessage("");
      setUrl("");
      const result = await action();
      if (!result.ok) { setMessage(result.error ?? "The payment method could not be updated."); return; }
      setUrl(result.url ?? "");
      setMessage(result.message ?? "Payment method request recorded.");
    });
  }

  return <section className="member-payment-method" aria-label="Recurring membership payment method">
    <h3>Payment method</h3>
    <p>Current method: {providerLabel} · {money(billing.amount_minor, billing.currency)} {billing.frequency} · next payment {next}.</p>
    {billing.provider_authority_state ? <p>Arrangement status: {billing.provider_authority_state.replaceAll("_", " ")}{billing.collection_status ? ` · ${billing.collection_status.replaceAll("_", " ")}` : ""}.</p> : null}
    {flowUnavailable ? <p role="alert">Saved card and setup status could not be checked. No changes were made; refresh this page or contact Madhouse staff.</p> : null}
    {existingCard ? <p><strong>{brand} ending {existingCard.card_last4}</strong> · Expires {String(existingCard.card_exp_month ?? "").padStart(2, "0")}/{existingCard.card_exp_year ?? "date unavailable"} · {existingCard.state === "active" && currentProvider === "stripe" ? "Active for Stripe billing" : existingCard.state === "method_authorized" ? "Card securely authorised; not yet used for collections" : existingCard.state === "subscription_pending" ? "Stripe is confirming the recurring arrangement" : "Not the active collection method"}</p> : null}
    {canSetup && !authorisedFlow ? <>
      <label><input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} /> I authorise {money(billing.amount_minor, billing.currency)} {billing.frequency}, with the first collection on {next}.</label>
      <button className="secondary" type="button" disabled={pending || !confirmed} onClick={() => run(() => createExistingMemberCardSetupAction({ organisationId, membershipId, customerId, idempotencyKey: crypto.randomUUID(), confirmBillingTerms: true }))}>{pending ? "Preparing secure setup…" : existingCard ? "Change card securely" : "Add recurring payment method"}</button>
      <small>Stripe securely saves your card. This step does not take a payment or change your paid-through date.</small>
    </> : currentProvider === "gocardless" ? <p role="status">Your current Direct Debit remains in control. Contact Madhouse staff before changing provider so you are not charged twice.</p> : null}
    {pendingFlow?.checkout_url ? <p role="status">Secure card setup is awaiting completion. <a href={pendingFlow.checkout_url} rel="noreferrer">Continue to Stripe</a></p> : null}
    {url ? <p><a href={url} rel="noreferrer">Continue to secure Stripe setup</a></p> : null}
    {authorisedFlow && canReplace ? <button className="secondary" type="button" disabled={pending} onClick={() => run(() => replaceExistingMemberStripePaymentMethodAction({ organisationId, flowId: authorisedFlow.id! }))}>{pending ? "Updating card…" : "Use this card for future payments"}</button> : null}
    {authorisedFlow && canStartRecurring ? <button className="primary" type="button" disabled={pending} onClick={() => run(() => activateMyExistingMemberStripeRecurringAction({ organisationId, flowId: authorisedFlow.id! }))}>{pending ? "Authorising future payments…" : `Authorise ${money(billing.amount_minor, billing.currency)} from ${next}`}</button> : null}
    {message ? <p role="status">{message}</p> : null}
  </section>;
}
