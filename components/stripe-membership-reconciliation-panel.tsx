"use client";

import { useState, useTransition } from "react";
import { readStripeMembershipReconciliationAction } from "@/app/club/payments/stripe-reconciliation/actions";

type Result = Awaited<ReturnType<typeof readStripeMembershipReconciliationAction>>;
const money = (amount: number | null, currency: string | null) => amount == null || !currency ? "Amount unavailable" : new Intl.NumberFormat("en-GB", { style: "currency", currency }).format(amount / 100);

export function StripeMembershipReconciliationPanel({ organisationId }: { organisationId: string }) {
  const [result, setResult] = useState<Result | null>(null);
  const [pending, startTransition] = useTransition();
  const run = () => startTransition(async () => setResult(await readStripeMembershipReconciliationAction(organisationId)));
  return <section className="club-list" aria-live="polite">
    <p>Retrieve existing Franchise Stripe customers, subscriptions, invoices and payment intents. This is a read-only comparison; it does not change memberships, payments or subscriptions.</p>
    <button type="button" className="primary" onClick={run} disabled={pending}>{pending ? "Retrieving Stripe records…" : "Retrieve existing memberships"}</button>
    {result && !result.ok ? <div role="alert"><strong>Reconciliation is incomplete</strong><p>{result.error}</p>{"provider" in result && result.provider ? <ReadStatus reads={result.provider.reads}/> : null}</div> : null}
    {result?.ok ? <>
      <p className="muted">Retrieved {new Date(result.checkedAt).toLocaleString("en-GB")} · account {result.account.id} · no R12 records changed.</p>
      <ReadStatus reads={result.reads}/>
      {!result.reads.complete ? <p role="alert">Some provider pages could not be read completely. Counts below are partial and must not be used to conclude that an account is empty.</p> : null}
      {result.reads.error ? <p role="alert">{result.reads.error.resource} could not be read ({result.reads.error.reason}{result.reads.error.status ? `, HTTP ${result.reads.error.status}` : ""}).</p> : null}
      <div className="club-list">
        <div className="club-detail-row"><strong>Subscriptions</strong><span>{result.subscriptions.length} retrieved · {result.subscriptions.filter(row => row.localMatchState === "matched").length} exact R12 matches · {result.subscriptions.filter(row => row.localMatchState === "unmatched").length} unmatched · {result.subscriptions.filter(row => row.localMatchState === "ambiguous").length} ambiguous</span></div>
        <div className="club-detail-row"><strong>Invoices</strong><span>{result.invoices.length} retrieved · {result.invoices.filter(row => row.paid).length} paid · {result.invoices.filter(row => row.status === "open" || row.status === "uncollectible").length} open or uncollectible</span></div>
        <div className="club-detail-row"><strong>Payment intents</strong><span>{result.paymentIntents.length} retrieved · {result.paymentIntents.filter(row => row.status === "succeeded").length} succeeded · {result.paymentIntents.filter(row => ["processing", "requires_action", "requires_payment_method"].includes(row.status)).length} pending or failed</span></div>
      </div>
      <details><summary>Subscription references and periods ({result.subscriptions.length})</summary><div className="club-list">{result.subscriptions.map(row => <article className="club-detail-row" key={row.id}><span><strong>{row.status} · {row.localMatchState}</strong><small>{row.id} · customer {row.customerReference ?? "unavailable"}</small><small>{row.items.map(item => `${item.priceReference ?? "price unavailable"} · ${money(item.amountMinor, item.currency)} per ${item.intervalCount && item.intervalCount !== 1 ? `${item.intervalCount} ` : ""}${item.interval ?? "period unavailable"}`).join("; ") || "No subscription items returned"}</small><small>Coverage {row.currentPeriodStart ?? "unknown"} – {row.currentPeriodEnd ?? "unknown"}{row.cancelAtPeriodEnd ? " · cancels at period end" : ""}</small></span><b>{row.localMatchState === "matched" ? `R12 ${row.localArrangementId}` : row.localMatchState}</b></article>)}</div></details>
      <details><summary>Invoices ({result.invoices.length})</summary><div className="club-list">{result.invoices.map(row => <article className="club-detail-row" key={row.id}><span><strong>{row.status ?? "unknown"} · {money(row.amountPaidMinor ?? row.amountDueMinor, row.currency)}</strong><small>{row.id} · subscription {row.subscriptionReference ?? "unavailable"} · customer {row.customerReference ?? "unavailable"}</small><small>Coverage {row.periodStart ?? "unknown"} – {row.periodEnd ?? "unknown"} · paid {row.paidAt ?? "not recorded"}</small></span></article>)}</div></details>
      <details><summary>Payment intents ({result.paymentIntents.length})</summary><div className="club-list">{result.paymentIntents.map(row => <article className="club-detail-row" key={row.id}><span><strong>{row.status} · {money(row.amountReceivedMinor ?? row.amountMinor, row.currency)}</strong><small>{row.id} · invoice {row.invoiceReference ?? "unavailable"} · customer {row.customerReference ?? "unavailable"}</small><small>Created {row.createdAt ?? "date unavailable"}</small></span></article>)}</div></details>
    </> : null}
  </section>;
}

function ReadStatus({ reads }: { reads: { customers: { records: number; pages: number; complete: boolean }; subscriptions: { records: number; pages: number; complete: boolean }; invoices: { records: number; pages: number; complete: boolean }; paymentIntents: { records: number; pages: number; complete: boolean }; error: { resource: string; status?: number; code?: string; reason: string } | null; complete: boolean } }) {
  const rows = [["Customers", reads.customers], ["Subscriptions", reads.subscriptions], ["Invoices", reads.invoices], ["Payment intents", reads.paymentIntents]] as const;
  return <div className="club-list">{rows.map(([label, resource]) => <div className="club-detail-row" key={label}><strong>{label}</strong><span>{resource.records} records{resource.complete ? " · complete" : " · incomplete"}<small>{resource.pages} pages{resource.pages ? " · API read successful" : " · no successful page"}</small></span></div>)}</div>;
}
