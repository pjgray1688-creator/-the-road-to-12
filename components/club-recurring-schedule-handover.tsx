"use client";

import { useEffect, useState } from "react";
import {
  approveRecurringScheduleAction,
  recordFirstMembershipCollectionVerificationAction,
  previewRecurringScheduleAction,
  recordMembershipHandoverAction,
  stageRecurringScheduleAction,
  suspendMembershipCollectionsAction,
  materializeRecurringScheduleRowAction,
  reverseRecurringScheduleMaterializationAction,
  resumeMembershipCollectionsAction,
} from "@/app/club/membership-billing/handover/actions";
import type { ScheduleImportResult } from "@/lib/recurring-schedule-import";

type ImportRow = { id: string; status: string; source_name: string; source_row_count: number; source_fingerprint: string; staged_at: string; source_manifest?: unknown };
type StagedRow = { id: string; import_id: string; schedule_data: Record<string, unknown>; validation_issues: unknown[]; review_exclusions: unknown[] };
type Materialization = { import_row_id: string; materialized_at: string; reversed_at: string | null };
const scheduleHeaders = "sourceScheduleId,organisationId,venue,memberReference,payerReference,membershipReference,productReference,provider,merchantAccount,stripeMerchantEntity,providerCustomerReference,providerSubscriptionReference,mandateOrPaymentMethodReference,amountMinor,currency,cadence,lastSuccessfulPayment,nextVerifiedCollection,pendingProviderPaymentReferences,outstandingObligationReferences,pendingRetryStatus,providerNotificationRequirement,providerNotificationLeadDays,providerNotificationEvidence,instruction,collectionAuthorityEvidence,consentEvidence,stripeMigrationOrReauthorisationEvidence,stripeAuthorityState,schedulingOwner";

export function ClubRecurringScheduleHandover({ organisationId, imports, rows, materializations = [], materializationAvailable = true, handoverAvailable = true, handoverReadyImportId = null, handoverCutoffAt = null, emergencySuspended = false }: { organisationId: string; imports: ImportRow[]; rows: StagedRow[]; materializations?: Materialization[]; materializationAvailable?: boolean; handoverAvailable?: boolean; handoverReadyImportId?: string | null; handoverCutoffAt?: string | null; emergencySuspended?: boolean }) {
  const [csv, setCsv] = useState(""); const [sourceName, setSourceName] = useState("");
  const [preview, setPreview] = useState<ScheduleImportResult | null>(null);
  const [message, setMessage] = useState(""); const [pending, setPending] = useState(false);
  const [selectedImport, setSelectedImport] = useState(imports.find(row => row.status === "approved")?.id ?? "");
  const [owner, setOwner] = useState("Club Manager"); const [cutoffAt, setCutoffAt] = useState(""); const [cutoffEvidence, setCutoffEvidence] = useState("");
  const [paymentsReviewed, setPaymentsReviewed] = useState(false); const [suspensionTested, setSuspensionTested] = useState(false);
  const [firstPaymentReference, setFirstPaymentReference] = useState(""); const [firstPaymentEvidence, setFirstPaymentEvidence] = useState("");
  const [finalReconciliationEvidence, setFinalReconciliationEvidence] = useState("");
  const [cutoffStatus, setCutoffStatus] = useState<{ cutoff: string; elapsed: boolean } | null>(null);
  const cutoffElapsed = Boolean(handoverCutoffAt && cutoffStatus?.cutoff === handoverCutoffAt && cutoffStatus.elapsed);
  useEffect(() => {
    if (!handoverCutoffAt) return;
    const update = () => setCutoffStatus({ cutoff: handoverCutoffAt, elapsed: Date.parse(handoverCutoffAt) <= Date.now() });
    const initialCheck = window.setTimeout(update, 0);
    const interval = window.setInterval(update, 60_000);
    return () => { window.clearTimeout(initialCheck); window.clearInterval(interval); };
  }, [handoverCutoffAt]);

  async function readFile(file?: File) {
    setPreview(null); setMessage("");
    if (!file) return;
    setSourceName(file.name);
    const contents = await file.text(); setCsv(contents);
    setPending(true);
    const result = await previewRecurringScheduleAction(organisationId, contents);
    setPending(false);
    if (!result.ok) setMessage(result.error);
    else setPreview(result.preview);
  }

  async function stage() {
    setPending(true); setMessage("");
    const result = await stageRecurringScheduleAction(organisationId, sourceName, csv);
    setPending(false); setMessage(result.ok ? (result.result && typeof result.result === "object" && "duplicate" in result.result && result.result.duplicate === true
      ? "This schedule export was already staged. No duplicate import was created."
      : "Schedule export staged for manager review. No billing arrangement or collection was activated.") : result.error);
  }

  async function approve(importId: string) {
    const note = window.prompt("Record the review evidence and approval reason.");
    if (note === null) return;
    setPending(true); const result = await approveRecurringScheduleAction(organisationId, importId, note); setPending(false);
    setMessage(result.ok ? "Schedule approval recorded. Collections remain disabled." : result.error);
  }

  async function recordHandover(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault(); setPending(true);
    const result = await recordMembershipHandoverAction({ organisationId, owner, cutoffAt: new Date(cutoffAt).toISOString(), importId: selectedImport, cutoffEvidence,
      finalCollectionReconciliationEvidence: finalReconciliationEvidence, pendingPaymentsReviewed: paymentsReviewed, emergencySuspensionTested: suspensionTested });
    setPending(false); setMessage(result.ok ? "Handover evidence recorded. Collection activation was not changed." : result.error);
  }

  async function materialize(row: StagedRow) {
    const schedule = row.schedule_data;
    const reason = window.prompt("Approval reason for recording this verified recurring schedule:");
    if (!reason?.trim()) return;
    const authorityEvidence = window.prompt("Reference the verified consent and collection authority evidence for the named payer:");
    if (!authorityEvidence?.trim()) return;
    const stripeTransferConfirmed = schedule.provider !== "stripe" || window.confirm("I verified this exact Stripe account ID is the Madhouse Franchise merchant, confirmed transferable or completed fresh payer authority for this subscription, customer and payment method, and confirmed the external cutoff. This will record one blocked future obligation; it will not submit a payment.");
    if (schedule.provider === "stripe" && !stripeTransferConfirmed) return;
    setPending(true);
    const result = await materializeRecurringScheduleRowAction({ organisationId, rowId: row.id, reason, authorityEvidence, stripeTransferConfirmed });
    setPending(false);
    setMessage(result.ok ? "Verified schedule recorded as an externally managed arrangement. Its future obligation is blocked from R12 submission." : result.error);
  }

  async function reverseMaterialization(row: StagedRow) {
    const reason = window.prompt("Reason to remove this local R12 materialization. The external provider schedule will remain unchanged:");
    if (!reason?.trim()) return;
    setPending(true);
    const result = await reverseRecurringScheduleMaterializationAction({ organisationId, rowId: row.id, reason });
    setPending(false);
    setMessage(result.ok ? "The local R12 arrangement and obligation were cancelled with an audit record. The external provider schedule was not changed." : result.error);
  }

  async function emergencySuspend() {
    if (!window.confirm("Block further R12-submitted recurring collections for this organisation? Payments already submitted to a provider, including provider-managed Stripe subscriptions, must also be reviewed in that provider account.")) return;
    const reason = window.prompt("Reason for emergency suspension:");
    if (!reason?.trim()) return;
    setPending(true); const result = await suspendMembershipCollectionsAction(organisationId, reason); setPending(false);
    const inFlight = result.ok && result.result && typeof result.result === "object" && "in_flight_payments_requiring_reconciliation" in result.result
      ? Number(result.result.in_flight_payments_requiring_reconciliation) : null;
    setMessage(result.ok ? `Emergency suspension recorded. ${inFlight ?? "Any"} submitted or in-flight provider payment${inFlight === 1 ? "" : "s"} still require reconciliation.` : result.error);
  }

  async function resumeAfterReconciliation() {
    if (!window.confirm("Resume schedule management after checking all submitted or in-flight payments? Existing arrangements will remain blocked and no collection will be enabled.")) return;
    const evidence = window.prompt("Reference the provider evidence confirming submitted and in-flight payments are reconciled:");
    if (!evidence?.trim()) return;
    setPending(true); const result = await resumeMembershipCollectionsAction(organisationId, evidence); setPending(false);
    setMessage(result.ok ? "Suspension cleared after reconciliation. Existing arrangements remain blocked and collection activation is unchanged." : result.error);
  }

  async function recordFirstCollection(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault(); setPending(true);
    const result = await recordFirstMembershipCollectionVerificationAction({ organisationId, importId: selectedImport,
      providerPaymentReference: firstPaymentReference, evidence: firstPaymentEvidence });
    setPending(false); setMessage(result.ok ? "First collection verification recorded. Collection activation was not changed." : result.error);
  }

  return <div className="club-form-grid">
    <section className="wide">
      <h2>Stage a verified schedule</h2>
      <p className="muted">Upload Club Manager’s authoritative export in the agreed R12 CSV format. Preview shows exclusions. Staging does not create or submit payments.</p>
      <label>Schedule export (CSV)<input type="file" accept=".csv,text/csv" onChange={event => void readFile(event.target.files?.[0])} /></label>
      <p className="muted">Use the template to prepare one schedule per row. Resolve member, payer and membership references to authoritative imported records. Separate multiple payment or obligation references with semicolons. Amounts use integer pence. GoCardless needs at least ten calendar days’ notice; Stripe authority must be transferable or freshly authorised through the Franchise merchant.</p>
      <a className="secondary" download="r12-schedule-handover-template.csv" href={`data:text/csv;charset=utf-8,${encodeURIComponent(`${scheduleHeaders}\n`)}`}>Download CSV template</a>
      <details><summary>Field guide</summary><p className="muted">The template includes schedule and organisation references, named payer and membership references, provider and merchant identifiers, amount and cadence, last and next verified payment dates, pending payment and obligation references, notification evidence, consent and collection authority, Stripe authority evidence, and scheduling owner. Keep provider references exactly as supplied. Uploading or previewing never activates a payment.</p></details>
      {preview ? <>
        <p>{preview.rows.length} schedules · {preview.rows.filter(row => row.issues.length === 0).length} clear for review · {preview.rows.filter(row => row.issues.length > 0).length} excluded or requiring review</p>
        {preview.rows.map((item, index) => <div className="club-detail-row" key={`${item.row.sourceScheduleId}:${index}`}>
          <div><strong>{item.row.memberReference || `Row ${index + 1}`} · {item.row.venue}</strong>
            <span className="muted">{item.row.provider} · {item.row.merchantAccount} · {item.row.nextVerifiedCollection || "Date missing"} · {item.row.currency} {(item.row.amountMinor / 100).toFixed(2)}</span>
            {item.issues.map(issue => <span className="muted" key={issue}>{issue}</span>)}
          </div><span className="status-pill">{item.issues.length ? "Excluded for review" : "Preview only"}</span>
        </div>)}
        <button className="primary" type="button" disabled={pending || !preview.rows.length || !preview.readyForManagerApproval} onClick={() => void stage()}>Stage import for manager approval</button>
      </> : null}
    </section>

    <section className="wide">
      <h2>Staged imports</h2>
      {imports.length ? imports.map(item => <div className="club-detail-row" key={item.id}>
        <div><strong>{item.source_name}</strong><span className="muted">{item.source_row_count} rows · fingerprint {item.source_fingerprint.slice(0, 12)}… · {new Date(item.staged_at).toLocaleString("en-GB")}</span></div>
        {Array.isArray(item.source_manifest) ? <details className="wide"><summary>Club Manager source provenance · {item.source_manifest.length} files</summary>{item.source_manifest.map((source, index) => { const item = source && typeof source === "object" ? source as Record<string, unknown> : {}; return <p className="muted" key={index}>{String(item.source ?? "Source unavailable")} · {String(item.venue ?? "Venue unknown")} · {String(item.branchId ?? "Branch unknown")} · {String(item.rows ?? 0)} rows · extracted {String(item.extractedAt ?? "unknown")} · SHA-256 {String(item.sha256 ?? "unavailable").slice(0, 12)}…</p>; })}</details> : null}
        <span className="status-pill">{item.status}</span>
        {item.status === "staged" ? <button className="secondary" type="button" disabled={pending} onClick={() => void approve(item.id)}>Approve reviewed schedule</button> : null}
        <div className="wide">
          {rows.filter(row => row.import_id === item.id).map((itemRow, index) => {
            const schedule = itemRow.schedule_data;
            const exclusions = [...itemRow.validation_issues, ...itemRow.review_exclusions].map(String);
            return <div className="club-detail-row" key={`${item.id}:${index}`}>
              <div><strong>{String(schedule.displayMemberReference ?? schedule.memberReference ?? `Row ${index + 1}`)} · {String(schedule.venue ?? "Venue unknown")}</strong>
                <span className="muted">{String(schedule.provider ?? "Provider unknown")} · {String(schedule.merchantAccount ?? "Account unknown")} · {String(schedule.nextVerifiedCollection ?? "Date missing")} · {String(schedule.currency ?? "")} {Number(schedule.amountMinor ?? 0) / 100}</span>
                {exclusions.map((reason, issueIndex) => <span className="muted" key={`${issueIndex}:${reason}`}>{reason}</span>)}
              </div><span className="status-pill">{exclusions.length ? "Excluded / review" : "Staged only"}</span>
          {(() => {
            const record = materializations.find(entry => entry.import_row_id === itemRow.id);
            const approved = imports.find(entry => entry.id === item.id)?.status === "approved";
            if (record?.reversed_at) return <span className="muted">Materialization reversed · {new Date(record.reversed_at).toLocaleString("en-GB")}</span>;
            if (record) return <><span className="muted">Externally managed arrangement and future obligation recorded · {new Date(record.materialized_at).toLocaleString("en-GB")} · R12 submissions blocked</span>{materializationAvailable ? <button className="secondary" type="button" disabled={pending} onClick={() => void reverseMaterialization(itemRow)}>Remove local R12 materialization</button> : <span className="muted">Arrangement controls are unavailable until the separate materialization update is installed.</span>}</>;
            if (approved && exclusions.length === 0 && handoverReadyImportId === item.id && cutoffElapsed && materializationAvailable) return <button className="secondary" type="button" disabled={pending} onClick={() => void materialize(itemRow)}>Record verified arrangement and obligation</button>;
            if (approved && exclusions.length === 0 && !materializationAvailable) return <span className="muted">Verified arrangement recording is unavailable until its separate reviewed database update is installed.</span>;
            if (approved && exclusions.length === 0) return <span className="muted">Materialization requires confirmed cutoff, final collection reconciliation, pending-payment review, and a tested unsuspended handover.</span>;
            return null;
          })()}
            </div>;
          })}
        </div>
      </div>) : <p className="muted">No schedule exports have been staged.</p>}
    </section>

    {handoverAvailable ? <section className="wide">
      <h2>Record handover evidence</h2>
      <form className="club-form-grid" onSubmit={event => void recordHandover(event)}>
        <label>Current scheduling owner<input value={owner} onChange={event => setOwner(event.target.value)} required /></label>
        <label>Confirmed Club Manager cutoff<input type="datetime-local" value={cutoffAt} onChange={event => setCutoffAt(event.target.value)} required /></label>
        <label className="wide">Approved schedule<select value={selectedImport} onChange={event => setSelectedImport(event.target.value)} required>
          <option value="">Select an approved schedule</option>{imports.filter(row => row.status === "approved").map(row => <option key={row.id} value={row.id}>{row.source_name} · {row.source_row_count} rows</option>)}
        </select></label>
        <label className="wide">Written cutoff evidence reference<input value={cutoffEvidence} onChange={event => setCutoffEvidence(event.target.value)} required /></label>
        <label className="wide">Final Club Manager collection reconciliation evidence<input value={finalReconciliationEvidence} onChange={event => setFinalReconciliationEvidence(event.target.value)} required minLength={10} /></label>
        <label><input type="checkbox" checked={paymentsReviewed} onChange={event => setPaymentsReviewed(event.target.checked)} /> Pending provider payments reconciled</label>
        <label><input type="checkbox" checked={suspensionTested} onChange={event => setSuspensionTested(event.target.checked)} /> Emergency suspension tested</label>
        <button className="primary" disabled={pending || !selectedImport || !paymentsReviewed || !suspensionTested || finalReconciliationEvidence.trim().length < 10}>Record handover evidence</button>
      </form>
      <p className="muted">Recording handover evidence does not enable recurring collection. First collection verification and an activation approval remain separate launch gates.</p>
      <form className="club-form-grid" onSubmit={event => void recordFirstCollection(event)}>
        <label>First provider payment reference<input value={firstPaymentReference} onChange={event => setFirstPaymentReference(event.target.value)} required /></label>
        <label>Reconciliation evidence reference<input value={firstPaymentEvidence} onChange={event => setFirstPaymentEvidence(event.target.value)} required /></label>
        <button className="secondary" disabled={pending || !selectedImport}>Record first collection verification</button>
      </form>
      <button className="secondary" type="button" disabled={pending} onClick={() => void emergencySuspend()}>Emergency block R12 collection submissions</button>
      {emergencySuspended ? <button className="secondary" type="button" disabled={pending} onClick={() => void resumeAfterReconciliation()}>Resume after provider reconciliation</button> : null}
    </section> : null}
    {message ? <p className="wide" role="status" aria-live="polite">{message}</p> : null}
  </div>;
}
