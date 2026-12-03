"use client";

import { useState, useTransition } from "react";
import { approveStripeCustomerIdentityAction, importStripeFinancialHistoryAction, readStripeCustomerMatchingAction, readStripeMembershipReconciliationAction } from "@/app/club/payments/stripe-reconciliation/actions";

type Result = Awaited<ReturnType<typeof readStripeMembershipReconciliationAction>>;
const money = (amount: number | null, currency: string | null) => amount == null || !currency ? "Amount unavailable" : new Intl.NumberFormat("en-GB", { style: "currency", currency }).format(amount / 100);
const maskEmail = (value: string | null) => {
  if (!value) return "email unavailable";
  const [local, domain] = value.split("@");
  return local && domain ? `${local.slice(0, 1)}••••@${domain}` : "email unavailable";
};

export function StripeMembershipReconciliationPanel({ organisationId }: { organisationId: string }) {
  const [result, setResult] = useState<Result | null>(null);
  const [pending, startTransition] = useTransition();
  const [importReason, setImportReason] = useState("");
  const [importResult, setImportResult] = useState<Awaited<ReturnType<typeof importStripeFinancialHistoryAction>> | null>(null);
  const [matching, setMatching] = useState<Awaited<ReturnType<typeof readStripeCustomerMatchingAction>> | null>(null);
  const run = () => startTransition(async () => setResult(await readStripeMembershipReconciliationAction(organisationId)));
  const runMatching = () => startTransition(async () => setMatching(await readStripeCustomerMatchingAction(organisationId)));
  return <section className="club-list" aria-live="polite">
    <p>Review existing Franchise subscriptions, and import account-attributed payment and settlement history from both Stripe accounts into R12’s audited provider finance ledger.</p>
    <button type="button" className="primary" onClick={run} disabled={pending}>{pending ? "Retrieving Stripe records…" : "Retrieve existing memberships"}</button>
    {result && !result.ok ? <div role="alert"><strong>Reconciliation is incomplete</strong><p>{result.error}</p>{"provider" in result && result.provider ? <ReadStatus reads={result.provider.reads}/> : null}</div> : null}
    {result?.ok ? <>
      <p className="muted">Retrieved {new Date(result.checkedAt).toLocaleString("en-GB")} · account {result.account.id} · no R12 records changed.</p>
      <ReadStatus reads={result.reads}/>
      {!result.reads.complete ? <p role="alert">Some provider pages could not be read completely. Counts below are partial and must not be used to conclude that an account is empty.</p> : null}
      {result.reads.error ? <p role="alert">{result.reads.error.resource} could not be read ({result.reads.error.reason}{result.reads.error.status ? `, HTTP ${result.reads.error.status}` : ""}{result.reads.error.missingPermission ? `; Stripe reports ${result.reads.error.missingPermission}` : ""}).</p> : null}
      <div className="club-list">
        <div className="club-detail-row"><strong>Subscriptions</strong><span>{result.subscriptions.length} retrieved · {result.subscriptions.filter(row => row.localMatchState === "matched").length} exact R12 matches · {result.subscriptions.filter(row => row.localMatchState === "unmatched").length} unmatched · {result.subscriptions.filter(row => row.localMatchState === "ambiguous").length} ambiguous</span></div>
        <div className="club-detail-row"><strong>Invoices</strong><span>{result.invoices.length} retrieved · {result.invoices.filter(row => row.paid).length} paid · {result.invoices.filter(row => row.status === "open" || row.status === "uncollectible").length} open or uncollectible</span></div>
        <div className="club-detail-row"><strong>Payment intents</strong><span>{result.paymentIntents.length} retrieved · {result.paymentIntents.filter(row => row.status === "succeeded").length} succeeded · {result.paymentIntents.filter(row => ["processing", "requires_action", "requires_payment_method"].includes(row.status)).length} pending or failed</span></div>
      </div>
      <details><summary>Subscription references and periods ({result.subscriptions.length})</summary><div className="club-list">{result.subscriptions.map(row => <article className="club-detail-row" key={row.id}><span><strong>{row.status} · {row.localMatchState}</strong><small>{row.id} · customer {row.customerReference ?? "unavailable"}</small><small>{row.items.map(item => `${item.priceReference ?? "price unavailable"} · ${money(item.amountMinor, item.currency)} per ${item.intervalCount && item.intervalCount !== 1 ? `${item.intervalCount} ` : ""}${item.interval ?? "period unavailable"}`).join("; ") || "No subscription items returned"}</small><small>Coverage {row.currentPeriodStart ?? "unknown"} – {row.currentPeriodEnd ?? "unknown"}{row.cancelAtPeriodEnd ? " · cancels at period end" : ""}</small></span><b>{row.localMatchState === "matched" ? `R12 ${row.localArrangementId}` : row.localMatchState}</b></article>)}</div></details>
      <details><summary>Invoices ({result.invoices.length})</summary><div className="club-list">{result.invoices.map(row => <article className="club-detail-row" key={row.id}><span><strong>{row.status ?? "unknown"} · {money(row.amountPaidMinor ?? row.amountDueMinor, row.currency)}</strong><small>{row.id} · subscription {row.subscriptionReference ?? "unavailable"} · customer {row.customerReference ?? "unavailable"}</small><small>Coverage {row.periodStart ?? "unknown"} – {row.periodEnd ?? "unknown"} · paid {row.paidAt ?? "not recorded"}</small></span></article>)}</div></details>
      <details><summary>Payment intents ({result.paymentIntents.length})</summary><div className="club-list">{result.paymentIntents.map(row => <article className="club-detail-row" key={row.id}><span><strong>{row.status} · {money(row.amountReceivedMinor ?? row.amountMinor, row.currency)}</strong><small>{row.id} · invoice {row.invoiceReference ?? "unavailable"} · customer {row.customerReference ?? "unavailable"}</small><small>Created {row.createdAt ?? "date unavailable"}</small></span></article>)}</div></details>
    </> : null}
    <details className="club-detail-row">
      <summary><strong>Import historical Stripe financial events from both accounts</strong></summary>
      <p>Imports successful Charges, failed attempts, refunds and disputes with available fees, net settlement, balance transaction and payout evidence. PaymentIntents and invoices are references for those events; a failed retry is not a new membership debt. No Stripe resources are created or changed.</p>
      <label>Reconciliation evidence and reason<textarea value={importReason} onChange={event => setImportReason(event.target.value)} minLength={10} maxLength={500} /></label>
      <button type="button" className="primary" disabled={pending || importReason.trim().length < 10} onClick={() => {
        if (!window.confirm("Import the complete read-only financial history from both Stripe accounts into R12? This writes only audited R12 reconciliation records.")) return;
        startTransition(async () => setImportResult(await importStripeFinancialHistoryAction({ organisationId, reason: importReason })));
      }}>{pending ? "Reading and importing Stripe history…" : "Import both Stripe accounts"}</button>
      {importResult && !importResult.ok ? <p role="alert">{importResult.error}</p> : null}
      {importResult?.ok ? <div className="club-list" role="status">{importResult.accounts.map(account => <article className="club-detail-row" key={account.account}>
        <strong>{account.account === "madhouse_franchise" ? "Madhouse Franchise" : "Madhouse Products & Services"}</strong>
        <span>{account.error ? `Import paused: ${account.error}` : `${account.records} provider events · ${account.inserted} added · ${account.updated} updated · ${account.unchanged} unchanged · ${account.deduplicated} already in R12 commerce · ${account.linked} allocated to customer · ${account.unallocated} awaiting matching · ${account.failed} failed`}</span>
      </article>)}</div> : null}
    </details>
    <details className="club-detail-row">
      <summary><strong>Review existing Stripe customer matches</strong></summary>
      <p>Matches use available customer profiles, retained original import fields, reviewed home venue and exact provider references. MembershipNumber and MemberId stay distinct. Household payer records require individual review. Zero-result searches remain visible so managers can choose a separate manual review.</p>
      <button type="button" className="secondary" disabled={pending} onClick={runMatching}>{pending ? "Reading both Stripe accounts…" : "Find unlinked Stripe customers"}</button>
      {matching && !matching.ok ? <p role="alert">{matching.error}</p> : null}
      {matching?.ok ? <>
        <p className="muted">R12 customer profiles: {matching.profileCount} · approved Stripe customer links: {matching.linkedCustomerCount}</p>
        {matching.accounts.map(account => <section className="club-list" key={account.account}>
          <h3>{account.account === "madhouse_franchise" ? "Madhouse Franchise" : "Madhouse Products & Services"}</h3>
          {!account.complete ? <p role="alert">{account.error}</p> : account.customers.length === 0 ? <p>No unlinked Stripe customers were returned for this account. This zero-result state is complete.</p> : <>
            <p>{account.customers.length} unlinked Stripe customers need review.</p>
            {account.customers.map(provider => <StripeCustomerMatchReview key={`${account.account}:${provider.providerCustomerReference}`}
              organisationId={organisationId} account={account.account} provider={provider}
              choices={matching.customerChoices} onComplete={runMatching}/>) }
          </>}
        </section>)}
      </> : null}
    </details>
  </section>;
}

function StripeCustomerMatchReview({ organisationId, account, provider, choices, onComplete }: {
  organisationId: string;
  account: "madhouse_franchise" | "madhouse_products_services";
  provider: { providerCustomerReference: string; name: string | null; email: string | null; historicalTransactionCount: number; candidates: Array<{ customerId: string; customerName: string; evidence: string[]; sourceIdentifiers: string[]; matchBasis: "provider_member_metadata" | "imported_provider_references" | "corroborated_identity" | "manual_verified"; householdPayerReview: boolean; venueCorroborated: boolean; ambiguous: boolean }> };
  choices: Array<{ customerId: string; displayName: string; email: string | null; sourceIdentifiers: string[]; venues: string[]; householdReview: boolean }>;
  onComplete: () => void;
}) {
  const [customerId, setCustomerId] = useState(provider.candidates.length === 1 ? provider.candidates[0].customerId : "");
  const [reason, setReason] = useState("");
  const [message, setMessage] = useState("");
  const [pending, startTransition] = useTransition();
  const selectedCandidate = provider.candidates.find(candidate => candidate.customerId === customerId);
  return <details className="club-detail-row">
    <summary><strong>{provider.name || "Unnamed Stripe customer"}</strong> · {maskEmail(provider.email)} · {provider.providerCustomerReference} · {provider.historicalTransactionCount} historical transactions · {provider.candidates.length} suggested R12 matches</summary>
    {provider.candidates.length === 0 ? <p>No corroborated identity candidate was found. Search the R12 customer list and use a manual match only after independent manager review.</p> : <ul>{provider.candidates.map(candidate => <li key={candidate.customerId}>{candidate.customerName}: {candidate.evidence.join(" · ")}{candidate.sourceIdentifiers.length ? ` · context only: ${candidate.sourceIdentifiers.join(", ")}` : ""}{candidate.ambiguous ? " · ambiguous identity; compare all candidates before approval" : ""}{candidate.householdPayerReview ? " · household payer needs individual review" : ""}</li>)}</ul>}
    <label>R12 customer<select value={customerId} onChange={event => setCustomerId(event.target.value)}><option value="">Choose a customer after review</option>{choices.map(choice => <option key={choice.customerId} value={choice.customerId}>{choice.displayName}{choice.email ? ` · ${choice.email}` : ""}{choice.venues.length ? ` · ${choice.venues.join("/")}` : ""}{choice.sourceIdentifiers.length ? ` · ${choice.sourceIdentifiers.join("/")}` : ""}{choice.householdReview ? " · household review" : ""}</option>)}</select></label>
    <label>Review evidence and reason<textarea value={reason} onChange={event => setReason(event.target.value)} minLength={10} maxLength={500}/></label>
    <button type="button" className="primary" disabled={pending || !customerId || reason.trim().length < 10} onClick={() => {
      if (!window.confirm("Approve this account-specific Stripe customer identity link? This allocates historical events to the selected R12 customer but does not assign a membership or activate collections.")) return;
      startTransition(async () => {
        const result = await approveStripeCustomerIdentityAction({ organisationId, account,
          providerCustomerReference: provider.providerCustomerReference, customerId,
          matchBasis: selectedCandidate?.matchBasis ?? "manual_verified", reason });
        setMessage(result.ok ? "Customer link approved and audited." : result.error);
        if (result.ok) onComplete();
      });
    }}>{pending ? "Rechecking and saving…" : "Approve customer match"}</button>
    {message ? <p role="status">{message}</p> : null}
  </details>;
}

function ReadStatus({ reads }: { reads: { customers: { records: number; pages: number; complete: boolean }; subscriptions: { records: number; pages: number; complete: boolean }; invoices: { records: number; pages: number; complete: boolean }; paymentIntents: { records: number; pages: number; complete: boolean }; error: { resource: string; status?: number; code?: string; reason: string } | null; complete: boolean } }) {
  const rows = [["Customers", reads.customers], ["Subscriptions", reads.subscriptions], ["Invoices", reads.invoices], ["Payment intents", reads.paymentIntents]] as const;
  return <div className="club-list">{rows.map(([label, resource]) => <div className="club-detail-row" key={label}><strong>{label}</strong><span>{resource.records} records{resource.complete ? " · complete" : " · incomplete"}<small>{resource.pages} pages{resource.pages ? " · API read successful" : " · no successful page"}</small></span></div>)}</div>;
}
