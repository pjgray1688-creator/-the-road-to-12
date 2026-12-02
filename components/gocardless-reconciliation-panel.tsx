"use client";

import { useState, useTransition } from "react";
import {
  importVerifiedGoCardlessHistoricalPayment,
  registerPendingGoCardlessPayment,
  readGoCardlessReconciliationAction,
  registerExternalGoCardlessArrangement,
} from "@/app/club/payments/gocardless-reconciliation/actions";

type Result = Awaited<ReturnType<typeof readGoCardlessReconciliationAction>>;
const label = (value: string) => value.replaceAll("_", " ");
const money = (minor: number, currency: string) => new Intl.NumberFormat("en-GB", { style: "currency", currency }).format(minor / 100);
const maskEmail = (value: string | null) => {
  if (!value) return "email unavailable";
  const [local, domain] = value.split("@");
  return local && domain ? `${local.slice(0, 1)}••••@${domain}` : "email unavailable";
};

function ExternalArrangementForm({ organisationId, candidate, choices, onComplete }: {
  organisationId: string;
  candidate: NonNullable<Extract<Result, { ok: true }> ["importCandidates"]>[number];
  choices: NonNullable<Extract<Result, { ok: true }> ["memberChoices"]>;
  onComplete: () => void;
}) {
  const [choice, setChoice] = useState("");
  const [reason, setReason] = useState("");
  const [message, setMessage] = useState("");
  const [pending, startTransition] = useTransition();
  return <details className="club-detail-row">
    <summary><strong>{candidate.account} · active provider subscription</strong> · {candidate.providerPlanReference}</summary>
    <p>£{(candidate.amountMinor / 100).toFixed(2)} {candidate.currency} · {candidate.frequency} · next due {candidate.nextDueAt}</p>
    <p className="muted">This records an existing external arrangement. It does not create a mandate, payment, future collection or membership access.</p>
    <label>Verified R12 member and active membership
      <select value={choice} onChange={event => setChoice(event.target.value)}>
        <option value="">Select the exact member after identity checks</option>
        {choices.map(row => <option key={`${row.customerId}:${row.membershipId}`} value={`${row.customerId}:${row.membershipId}`}>{row.name} · {row.productName} · {row.status}</option>)}
      </select>
    </label>
    <label>Verification evidence and reason<textarea value={reason} onChange={event => setReason(event.target.value)} minLength={10} maxLength={500} /></label>
    <button type="button" className="secondary" disabled={pending || !choice || reason.trim().length < 10} onClick={() => startTransition(async () => {
      setMessage("");
      const [customerId, membershipId] = choice.split(":");
      const result = await registerExternalGoCardlessArrangement({
        organisationId, account: candidate.account, customerId, membershipId,
        providerCustomerReference: candidate.providerCustomerReference,
        providerMandateReference: candidate.providerMandateReference,
        providerPlanReference: candidate.providerPlanReference, reason,
      });
      setMessage(result.ok ? (result.alreadyRegistered ? "This contract was already registered." : "Existing contract registered as externally managed; R12 collections remain blocked.") : result.error);
      if (result.ok) onComplete();
    })}>{pending ? "Verifying and saving…" : "Register existing arrangement"}</button>
    {message ? <p role="status">{message}</p> : null}
  </details>;
}

function HistoricalPaymentForm({ organisationId, row, arrangementId, onComplete }: {
  organisationId: string;
  row: Extract<Result, { ok: true }> ["matches"][number];
  arrangementId: string;
  onComplete: () => void;
}) {
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const [reason, setReason] = useState("");
  const [message, setMessage] = useState("");
  const [pending, startTransition] = useTransition();
  const settled = row.status === "paid_out";
  return <details className="club-detail-row">
    <summary><strong>{row.account} · payment {row.status}</strong> · {row.providerId}</summary>
    <p>{row.amountMinor == null ? "Amount unavailable" : `£${(row.amountMinor / 100).toFixed(2)} ${row.currency ?? ""}`} · charge date {row.chargeDate ?? "not supplied"}</p>
    {settled ? <>
      <p className="muted">Enter the membership period this specific payment covered, using the verified agreement or payment evidence. Dates and membership status will not be changed.</p>
      <label>Coverage starts<input type="date" value={start} onChange={event => setStart(event.target.value)} /></label>
      <label>Paid-through date<input type="date" value={end} onChange={event => setEnd(event.target.value)} /></label>
      <label>Evidence and reason<textarea value={reason} onChange={event => setReason(event.target.value)} minLength={10} maxLength={500} /></label>
      <button type="button" className="secondary" disabled={pending || !start || !end || reason.trim().length < 10} onClick={() => startTransition(async () => {
        setMessage("");
        const result = await importVerifiedGoCardlessHistoricalPayment({
          organisationId, account: row.account, arrangementId, paymentReference: row.providerId,
          coverageStart: start, coverageEnd: end, reason,
        });
        setMessage(result.ok ? (result.alreadyImported ? "This payment was already recorded." : "Confirmed provider payment recorded with the reviewed coverage period.") : result.error);
        if (result.ok) onComplete();
      })}>{pending ? "Checking provider and saving…" : "Record verified historical payment"}</button>
    </> : <p role="status">{row.status === "confirmed" ? "Provider confirmed, but not yet paid out. This is not counted as received revenue and cannot extend coverage yet." : "This payment is not settled. Do not apply a covered period or extend paid-through from it."}</p>}
    {message ? <p role="status">{message}</p> : null}
  </details>;
}

function PendingPaymentForm({ organisationId, row, arrangementId, onComplete }: {
  organisationId: string; row: Extract<Result, { ok: true }> ["matches"][number]; arrangementId: string; onComplete: () => void;
}) {
  const [reason, setReason] = useState("");
  const [message, setMessage] = useState("");
  const [pending, startTransition] = useTransition();
  return <details className="club-detail-row">
    <summary><strong>{row.account} · pending provider payment</strong> · {row.providerId}</summary>
    <p>{row.amountMinor == null ? "Amount unavailable" : `£${(row.amountMinor / 100).toFixed(2)} ${row.currency ?? ""}`} · scheduled {row.chargeDate ?? "date not supplied"}</p>
    <p className="muted">This records an existing {row.status === "confirmed" ? "confirmed but not yet paid-out" : "pending"} provider payment so signed GoCardless updates can reconcile it. It creates no received-payment ledger entry, collection, mandate or membership access.</p>
    <label>Verification evidence and reason<textarea value={reason} onChange={event => setReason(event.target.value)} minLength={10} maxLength={500} /></label>
    <button type="button" className="secondary" disabled={pending || reason.trim().length < 10} onClick={() => startTransition(async () => {
      setMessage("");
      const result = await registerPendingGoCardlessPayment({ organisationId, account: row.account, arrangementId, paymentReference: row.providerId, reason });
      setMessage(result.ok ? (result.alreadyRegistered ? "This pending payment was already recorded." : "Existing pending payment registered; no payment was posted.") : result.error);
      if (result.ok) onComplete();
    })}>{pending ? "Verifying provider payment…" : "Register existing pending payment"}</button>
    {message ? <p role="status">{message}</p> : null}
  </details>;
}

export function GoCardlessReconciliationPanel({ organisationId }: { organisationId: string }) {
  const [result, setResult] = useState<Result | null>(null);
  const [pending, startTransition] = useTransition();
  const run = () => startTransition(async () => setResult(await readGoCardlessReconciliationAction(organisationId)));
  return <section className="club-list" aria-live="polite">
    <p>Retrieve live records from both accounts. Mapping and payment imports require a separate audited manager action. R12 will not create or replace provider mandates or collections.</p>
    <button type="button" className="primary" onClick={run} disabled={pending}>{pending ? "Retrieving account records…" : "Retrieve and compare records"}</button>
    {result && !result.ok ? <div role="alert"><strong>Reconciliation could not run</strong><p>{result.error}</p>{"accounts" in result && result.accounts ? <div className="club-list">{result.accounts.map(account => <div className="club-detail-row" key={account.account}><strong>{account.account === "carlton" ? "Carlton" : "Rotherham"}</strong><span>{account.resources ? `Customers ${account.resources.customers} · Mandates ${account.resources.mandates} · Subscriptions ${account.resources.subscriptions} · Payments ${account.resources.payments}` : account.error ?? (account.configured ? "Configured" : "Not configured")}<small>{account.reads ? `HTTP ${account.reads.customers.httpStatus}/${account.reads.mandates.httpStatus}/${account.reads.subscriptions.httpStatus}/${account.reads.payments.httpStatus} · pages ${account.reads.customers.pages}/${account.reads.mandates.pages}/${account.reads.subscriptions.pages}/${account.reads.payments.pages}` : account.error ? "Provider response status unavailable" : "Not retrieved"}</small></span></div>)}</div> : null}{"providerGroups" in result && result.providerGroups ? <ProviderCustomerGroups groups={result.providerGroups}/> : null}</div> : null}
    {result?.ok ? <>
      <p className="muted">Retrieved {new Date(result.checkedAt).toLocaleString("en-GB")} · build {result.deployment}</p>
      <div className="club-list">{result.accounts.map(account => <article className="club-detail-row" key={account.account}><strong>{account.account === "carlton" ? "Carlton" : "Rotherham"}</strong><span>Customers {account.resources?.customers ?? 0} · Mandates {account.resources?.mandates ?? 0} · Subscriptions {account.resources?.subscriptions ?? 0} · Payments {account.resources?.payments ?? 0}<small>{account.reads ? `HTTP ${account.reads.customers.httpStatus}/${account.reads.mandates.httpStatus}/${account.reads.subscriptions.httpStatus}/${account.reads.payments.httpStatus} · pages ${account.reads.customers.pages}/${account.reads.mandates.pages}/${account.reads.subscriptions.pages}/${account.reads.payments.pages}` : "Provider response status unavailable"}</small></span></article>)}</div>
      <div className="club-list">
        <div className="club-detail-row"><strong>R12 billing arrangements</strong><span>{result.localArrangementCount}</span></div>
        <div className="club-detail-row"><strong>Exact reference matches</strong><span>{result.classificationCounts.matched}</span></div>
        <div className="club-detail-row"><strong>Unlinked exact arrangements</strong><span>{result.classificationCounts.needsAccountLink}</span></div>
        <div className="club-detail-row"><strong>Unmatched provider records</strong><span>{result.classificationCounts.unmatched}</span></div>
        <div className="club-detail-row"><strong>Payment identity matches to review</strong><span>{result.classificationCounts.paymentImportReview}</span></div>
        <div className="club-detail-row"><strong>Ambiguous; manual review</strong><span>{result.classificationCounts.ambiguous}</span></div>
        <div className="club-detail-row"><strong>Active subscription mappings available</strong><span>{result.importCandidates.length}</span></div>
      </div>
      {!result.membershipChoicesAvailable ? <div role="alert"><strong>Import actions paused</strong><p>{result.membershipChoicesUnavailableMessage}</p></div> : null}
      {result.membershipChoicesAvailable ? result.importCandidates.map(candidate => <ExternalArrangementForm key={`${candidate.account}:${candidate.providerPlanReference}`} organisationId={organisationId} candidate={candidate} choices={result.memberChoices} onComplete={run} />) : null}
      {result.membershipChoicesAvailable ? result.matches.filter(row => row.resourceType === "payment" && row.classification === "import_review" && row.status === "paid_out" && row.localArrangementIds.length === 1).map(row => <HistoricalPaymentForm key={`${row.account}:${row.providerId}`} organisationId={organisationId} row={row} arrangementId={row.localArrangementIds[0]} onComplete={run} />) : null}
      {result.membershipChoicesAvailable ? result.matches.filter(row => row.resourceType === "payment" && row.classification === "import_review" && ["pending_submission", "submitted", "confirmed"].includes(row.status) && row.localArrangementIds.length === 1).map(row => <PendingPaymentForm key={`${row.account}:${row.providerId}`} organisationId={organisationId} row={row} arrangementId={row.localArrangementIds[0]} onComplete={run} />) : null}
      <p className="muted">Customer names and masked contact details are shown to authorised managers to support verification. Exact imported references identify a source profile but do not create an account link or billing arrangement.</p>
      <ProviderCustomerGroups groups={result.providerGroups}/>
    </> : null}
  </section>;
}

function ProviderCustomerGroups({ groups }: { groups: NonNullable<Extract<Result, { ok: true }> ["providerGroups"]> }) {
  return <details><summary>Provider customers and payment history ({groups.length})</summary><div className="club-list">{groups.map(group => <details className="club-detail-row" key={`${group.account}:${group.customerReference}`}>
    <summary><strong>{group.displayName ?? "Name unavailable"}</strong> · {group.account} · {maskEmail(group.email)}</summary>
    <p>Provider customer {group.customerReference}{group.sourceMatchState === "exact" && group.sourceCustomerId ? ` · exact imported Club customer ${group.sourceCustomerId} · legacy reference ${group.sourceLegacyReferences.join(", ") || "not retained"} · manager confirmation required` : group.sourceMatchState === "conflict" ? " · conflicting imported customer or legacy references; individual review required" : " · no exact imported provider reference"}</p>
    {group.sourceMemberLabels.length ? <p>Imported member evidence: {group.sourceMemberLabels.join("; ")}{group.sourceMembershipNames.length ? ` · package ${group.sourceMembershipNames.join("; ")}` : ""}</p> : null}
    {group.sourceBillingAmounts.length || group.sourceBillingIntervals.length || group.sourceNextPaymentDates.length ? <p>Import-source billing evidence (not provider schedule confirmation): {group.sourceBillingAmounts.length ? `amount ${group.sourceBillingAmounts.join("; ")} · ` : ""}{group.sourceBillingIntervals.length ? `interval ${group.sourceBillingIntervals.join("; ")} · ` : ""}{group.sourceNextPaymentDates.length ? `next payment date ${group.sourceNextPaymentDates.join("; ")}` : ""}</p> : null}
    {group.sourceHouseholdReferences.length || group.sourcePayerReferences.length ? <p role="note">Household or payer evidence exists; this provider relationship requires individual verification before mapping.</p> : null}
    <p>{group.mandates.length} mandates · {group.paymentCount} payments{Object.entries(group.totalsByCurrency).map(([currency, totals]) => ` · ${currency}: paid out ${money(totals.paidOutMinor, currency)}; other statuses ${money(totals.otherStatusMinor, currency)} (not counted as received revenue)`)}</p>
    <p className="muted">Payments by status: {Object.entries(group.paymentStatusCounts).map(([status, count]) => `${label(status)} ${count}`).join(" · ") || "none"}</p>
    {group.mandates.length ? <ul>{group.mandates.map(mandate => <li key={mandate.id}>{mandate.id} · {label(mandate.status)}{mandate.sourceMatchState === "exact" ? ` · exact imported mandate/customer reference for ${mandate.sourceMemberLabels.join("; ") || mandate.sourceLegacyReferences.join(", ")}` : mandate.sourceMatchState === "conflict" ? " · conflicting source identity; manual review required" : " · no exact imported mandate reference"}</li>)}</ul> : <p>No mandate returned for this customer.</p>}
  </details>)}</div></details>;
}
