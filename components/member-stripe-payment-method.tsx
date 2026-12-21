"use client";

import { useState, useTransition } from "react";
import { createExistingMemberCardSetupAction } from "@/app/club/members/stripe-payments/actions";

type Billing = { amount_minor: number; currency: string; frequency: string; next_due_at: string };
type SavedCard = { state: string; card_brand?: string; card_last4?: string; card_exp_month?: number; card_exp_year?: number };
const money = (minor: number, currency: string) => new Intl.NumberFormat("en-GB", { style: "currency", currency }).format(minor / 100);

export function MemberStripePaymentMethod({ organisationId, membershipId, customerId, currentProvider, billing, flows = [] }: { organisationId: string; membershipId: string; customerId: string; currentProvider: string; billing: Billing; flows?: SavedCard[] }) {
  const [pending, start] = useTransition(); const [url, setUrl] = useState(""); const [message, setMessage] = useState(""); const [confirmed, setConfirmed] = useState(false);
  const next = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", dateStyle: "medium" }).format(new Date(billing.next_due_at));
  return <section className="member-payment-method">
    <h3>Payment method</h3>
    <p>Current method: {currentProvider === "gocardless" ? "GoCardless Direct Debit" : "Stripe card"} · {money(billing.amount_minor, billing.currency)} {billing.frequency} · next collection {next}. Saving a card does not change this arrangement or take a payment. Staff must confirm any provider handover separately.</p>
    {flows.find(flow => flow.card_last4 && ["method_authorized", "subscription_pending", "active", "replaced"].includes(flow.state)) ? (() => { const card = flows.find(flow => flow.card_last4 && ["method_authorized", "subscription_pending", "active", "replaced"].includes(flow.state))!; const brand = card.card_brand ? card.card_brand === "amex" ? "American Express" : `${card.card_brand[0].toUpperCase()}${card.card_brand.slice(1)}` : "Card"; return <p><strong>{brand} ending {card.card_last4}</strong> · Expires {String(card.card_exp_month ?? "").padStart(2, "0")}/{card.card_exp_year ?? "date unavailable"} · {card.state === "active" && currentProvider === "stripe" ? "Saved for Stripe billing" : "Authorised, not yet the active collection method"}</p>; })() : null}
    <label><input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} /> I confirm these are my current agreed membership terms.</label>
    <button className="secondary" type="button" disabled={pending || !confirmed} onClick={() => start(async () => { setMessage(""); setUrl(""); const result = await createExistingMemberCardSetupAction({ organisationId, membershipId, customerId, idempotencyKey: crypto.randomUUID(), confirmBillingTerms: true }); if (!result.ok) { setMessage(result.error); return; } setUrl(result.url ?? ""); setMessage(result.message ?? "Secure Stripe setup is ready."); })}>{pending ? "Preparing Stripe setup…" : "Add or update card securely"}</button>
    {url ? <p><a href={url} rel="noreferrer">Open secure Stripe card setup</a></p> : null}{message ? <p role="status">{message}</p> : null}
  </section>;
}
