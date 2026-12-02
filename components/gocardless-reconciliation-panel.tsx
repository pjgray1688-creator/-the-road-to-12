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
  const settled = row.status === "paid_out" || row.status === "confirmed";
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
    </> : <p role="status">This payment is not settled. Do not apply a covered period or extend paid-through from it.</p>}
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
    <p className="muted">This records an existing pending payment so signed GoCardless updates can reconcile it. It creates no payment record, collection, mandate or membership access.</p>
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
    {result && !result.ok ? <div role="alert"><strong>Reconciliation could not run</strong><p>{result.error}</p>{"accounts" in result && result.accounts ? <div className="club-list">{result.accounts.map(account => <div className="club-detail-row" key={account.account}><strong>{account.account === "carlton" ? "Carlton" : "Rotherham"}</strong><span>{account.resources ? `Customers ${account.resources.customers} · Mandates ${account.resources.mandates} · Subscriptions ${account.resources.subscriptions} · Payments ${account.resources.payments}` : account.error ?? (account.configured ? "Configured" : "Not configured")}<small>{account.reads ? `HTTP ${account.reads.customers.httpStatus}/${account.reads.mandates.httpStatus}/${account.reads.subscriptions.httpStatus}/${account.reads.payments.httpStatus} · pages ${account.reads.customers.pages}/${account.reads.mandates.pages}/${account.reads.subscriptions.pages}/${account.reads.payments.pages}` : account.error ? "Provider response status unavailable" : "Not retrieved"}</small></span></div>)}</div> : null}</div> : null}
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
      <p className="muted">Only provider references and payment status are shown. No names, email addresses or bank details are retrieved from GoCardless.</p>
      {!result.membershipChoicesAvailable ? <div role="alert"><strong>Import actions paused</strong><p>{result.membershipChoicesUnavailableMessage}</p></div> : null}
      {result.membershipChoicesAvailable ? result.importCandidates.map(candidate => <ExternalArrangementForm key={`${candidate.account}:${candidate.providerPlanReference}`} organisationId={organisationId} candidate={candidate} choices={result.memberChoices} onComplete={run} />) : null}
      {result.membershipChoicesAvailable ? result.matches.filter(row => row.resourceType === "payment" && row.classification === "import_review" && (row.status === "confirmed" || row.status === "paid_out") && row.localArrangementIds.length === 1).map(row => <HistoricalPaymentForm key={`${row.account}:${row.providerId}`} organisationId={organisationId} row={row} arrangementId={row.localArrangementIds[0]} onComplete={run} />) : null}
      {result.membershipChoicesAvailable ? result.matches.filter(row => row.resourceType === "payment" && row.classification === "import_review" && ["pending_submission", "submitted"].includes(row.status) && row.localArrangementIds.length === 1).map(row => <PendingPaymentForm key={`${row.account}:${row.providerId}`} organisationId={organisationId} row={row} arrangementId={row.localArrangementIds[0]} onComplete={run} />) : null}
      <details><summary>Review provider references ({result.matches.length}, maximum 500 shown)</summary><div className="club-list">{result.matches.map((row, index) => <div className="club-detail-row" key={`${row.resourceType}:${row.providerId}:${index}`}><span><strong>{label(row.resourceType)} · {row.status}</strong><small>{row.providerId}{row.localArrangementIds.length ? ` · R12 ${row.localArrangementIds.join(", ")}` : " · no exact R12 reference match"}{row.accountCollision ? " · ID exists in both accounts" : ""}</small></span><b>{label(row.classification)}</b></div>)}</div></details>
    </> : null}
  </section>;
}
