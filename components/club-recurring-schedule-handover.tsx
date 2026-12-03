"use client";

import { useState } from "react";
import {
  approveRecurringScheduleAction,
  recordFirstMembershipCollectionVerificationAction,
  previewRecurringScheduleAction,
  recordMembershipHandoverAction,
  stageRecurringScheduleAction,
  suspendMembershipCollectionsAction,
} from "@/app/club/membership-billing/handover/actions";
import type { ScheduleImportResult } from "@/lib/recurring-schedule-import";

type ImportRow = { id: string; status: string; source_name: string; source_row_count: number; source_fingerprint: string; staged_at: string };
type StagedRow = { import_id: string; schedule_data: Record<string, unknown>; validation_issues: unknown[]; review_exclusions: unknown[] };

export function ClubRecurringScheduleHandover({ organisationId, imports, rows }: { organisationId: string; imports: ImportRow[]; rows: StagedRow[] }) {
  const [csv, setCsv] = useState(""); const [sourceName, setSourceName] = useState("");
  const [preview, setPreview] = useState<ScheduleImportResult | null>(null);
  const [message, setMessage] = useState(""); const [pending, setPending] = useState(false);
  const [selectedImport, setSelectedImport] = useState(imports.find(row => row.status === "approved")?.id ?? "");
  const [owner, setOwner] = useState("Club Manager"); const [cutoffAt, setCutoffAt] = useState(""); const [cutoffEvidence, setCutoffEvidence] = useState("");
  const [paymentsReviewed, setPaymentsReviewed] = useState(false); const [suspensionTested, setSuspensionTested] = useState(false);
  const [firstPaymentReference, setFirstPaymentReference] = useState(""); const [firstPaymentEvidence, setFirstPaymentEvidence] = useState("");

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
      pendingPaymentsReviewed: paymentsReviewed, emergencySuspensionTested: suspensionTested });
    setPending(false); setMessage(result.ok ? "Handover evidence recorded. Collection activation was not changed." : result.error);
  }

  async function emergencySuspend() {
    if (!window.confirm("Block further R12-submitted recurring collections for this organisation? Payments already submitted to a provider, including provider-managed Stripe subscriptions, must also be reviewed in that provider account.")) return;
    const reason = window.prompt("Reason for emergency suspension:");
    if (!reason?.trim()) return;
    setPending(true); const result = await suspendMembershipCollectionsAction(organisationId, reason); setPending(false);
    setMessage(result.ok ? "Emergency suspension recorded. Reconcile any provider payments already submitted." : result.error);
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
      <p className="muted">Required columns: sourceScheduleId, organisationId, venue, memberReference, payerReference, membershipReference, productReference, provider, merchantAccount, mandateOrPaymentMethodReference, amountMinor, currency, cadence, lastSuccessfulPayment, nextVerifiedCollection, pendingProviderPaymentReferences, outstandingObligationReferences, instruction, collectionAuthorityEvidence, consentEvidence, stripeMigrationOrReauthorisationEvidence, schedulingOwner. Separate multiple references with semicolons. Amounts are integer minor units.</p>
      {preview ? <>
        <p>{preview.rows.length} schedules · {preview.rows.filter(row => row.issues.length === 0).length} clear for review · {preview.rows.filter(row => row.issues.length > 0).length} excluded or requiring review</p>
        {preview.rows.map((item, index) => <div className="club-detail-row" key={`${item.row.sourceScheduleId}:${index}`}>
          <div><strong>{item.row.memberReference || `Row ${index + 1}`} · {item.row.venue}</strong>
            <span className="muted">{item.row.provider} · {item.row.merchantAccount} · {item.row.nextVerifiedCollection || "Date missing"} · {item.row.currency} {(item.row.amountMinor / 100).toFixed(2)}</span>
            {item.issues.map(issue => <span className="muted" key={issue}>{issue}</span>)}
          </div><span className="status-pill">{item.issues.length ? "Excluded for review" : "Preview only"}</span>
        </div>)}
        <button className="primary" type="button" disabled={pending || !preview.rows.length || preview.errors.length > 0} onClick={() => void stage()}>Stage import for manager approval</button>
      </> : null}
    </section>

    <section className="wide">
      <h2>Staged imports</h2>
      {imports.length ? imports.map(item => <div className="club-detail-row" key={item.id}>
        <div><strong>{item.source_name}</strong><span className="muted">{item.source_row_count} rows · fingerprint {item.source_fingerprint.slice(0, 12)}… · {new Date(item.staged_at).toLocaleString("en-GB")}</span></div>
        <span className="status-pill">{item.status}</span>
        {item.status === "staged" ? <button className="secondary" type="button" disabled={pending} onClick={() => void approve(item.id)}>Approve reviewed schedule</button> : null}
        <div className="wide">
          {rows.filter(row => row.import_id === item.id).map((itemRow, index) => {
            const schedule = itemRow.schedule_data;
            const exclusions = [...itemRow.validation_issues, ...itemRow.review_exclusions].map(String);
            return <div className="club-detail-row" key={`${item.id}:${index}`}>
              <div><strong>{String(schedule.memberReference ?? `Row ${index + 1}`)} · {String(schedule.venue ?? "Venue unknown")}</strong>
                <span className="muted">{String(schedule.provider ?? "Provider unknown")} · {String(schedule.merchantAccount ?? "Account unknown")} · {String(schedule.nextVerifiedCollection ?? "Date missing")} · {String(schedule.currency ?? "")} {Number(schedule.amountMinor ?? 0) / 100}</span>
                {exclusions.map((reason, issueIndex) => <span className="muted" key={`${issueIndex}:${reason}`}>{reason}</span>)}
              </div><span className="status-pill">{exclusions.length ? "Excluded / review" : "Staged only"}</span>
            </div>;
          })}
        </div>
      </div>) : <p className="muted">No schedule exports have been staged.</p>}
    </section>

    <section className="wide">
      <h2>Record handover evidence</h2>
      <form className="club-form-grid" onSubmit={event => void recordHandover(event)}>
        <label>Current scheduling owner<input value={owner} onChange={event => setOwner(event.target.value)} required /></label>
        <label>Confirmed Club Manager cutoff<input type="datetime-local" value={cutoffAt} onChange={event => setCutoffAt(event.target.value)} required /></label>
        <label className="wide">Approved schedule<select value={selectedImport} onChange={event => setSelectedImport(event.target.value)} required>
          <option value="">Select an approved schedule</option>{imports.filter(row => row.status === "approved").map(row => <option key={row.id} value={row.id}>{row.source_name} · {row.source_row_count} rows</option>)}
        </select></label>
        <label className="wide">Written cutoff evidence reference<input value={cutoffEvidence} onChange={event => setCutoffEvidence(event.target.value)} required /></label>
        <label><input type="checkbox" checked={paymentsReviewed} onChange={event => setPaymentsReviewed(event.target.checked)} /> Pending provider payments reconciled</label>
        <label><input type="checkbox" checked={suspensionTested} onChange={event => setSuspensionTested(event.target.checked)} /> Emergency suspension tested</label>
        <button className="primary" disabled={pending || !selectedImport}>Record handover evidence</button>
      </form>
      <p className="muted">Recording handover evidence does not enable recurring collection. First collection verification and an activation approval remain separate launch gates.</p>
      <form className="club-form-grid" onSubmit={event => void recordFirstCollection(event)}>
        <label>First provider payment reference<input value={firstPaymentReference} onChange={event => setFirstPaymentReference(event.target.value)} required /></label>
        <label>Reconciliation evidence reference<input value={firstPaymentEvidence} onChange={event => setFirstPaymentEvidence(event.target.value)} required /></label>
        <button className="secondary" disabled={pending || !selectedImport}>Record first collection verification</button>
      </form>
      <button className="secondary" type="button" disabled={pending} onClick={() => void emergencySuspend()}>Emergency block R12 collection submissions</button>
    </section>
    {message ? <p className="wide" role="status" aria-live="polite">{message}</p> : null}
  </div>;
}
