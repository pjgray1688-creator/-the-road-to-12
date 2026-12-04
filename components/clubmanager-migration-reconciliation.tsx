"use client";

import { useState } from "react";
import { previewClubManagerMigration, type ClubManagerMigrationPreview } from "@/lib/clubmanager-migration";
import { stageClubManagerRecurringEvidenceAction } from "@/app/club/membership-billing/handover/actions";
import styles from "./clubmanager-migration-reconciliation.module.css";
import Link from "next/link";

const number = (value: number) => value.toLocaleString("en-GB");
const reportCount = (value: number | null) => value === null ? "—" : number(value);

export function ClubManagerMigrationReconciliation({ organisationId }: { organisationId: string }) {
  const [preview, setPreview] = useState<ClubManagerMigrationPreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [sourceFiles, setSourceFiles] = useState<Array<{ name: string; contents: string }>>([]);

  const load = async (selected: FileList | null) => {
    if (!selected?.length) return;
    setBusy(true); setMessage(""); setPreview(null);
    try {
      const files = await Promise.all(Array.from(selected).map(async file => ({ name: file.name, contents: await file.text() })));
      const result = await previewClubManagerMigration(files, new Date().toISOString(), { Rotherham: 120, Carlton: 102 });
      setSourceFiles(files);
      setPreview(result);
      setMessage(`${number(files.length)} source files analysed in this browser. File contents were not uploaded.`);
    } catch {
      setMessage("The selected sources could not be analysed. Check the file format and try again.");
    } finally { setBusy(false); }
  };

  const stageRecurringEvidence = async () => {
    const structured = sourceFiles.filter(file => file.name.toLocaleLowerCase("en-GB").endsWith(".json") && /(recurring-payment-schedules|remaining-member-arrangements|payment-methods)/i.test(file.name));
    setBusy(true); setMessage("");
    const result = await stageClubManagerRecurringEvidenceAction(organisationId, structured);
    setBusy(false);
    setMessage(result.ok ? `Staged ${number(result.rows)} legacy recurrence rows in the existing blocked schedule review queue. No billing, membership, access or collection was activated.` : result.error);
  };

  const download = () => {
    if (!preview) return;
    const url = URL.createObjectURL(new Blob([JSON.stringify(preview.safeReport, null, 2)], { type: "application/json" }));
    const link = document.createElement("a"); link.href = url; link.download = "clubmanager-migration-reconciliation.json"; link.click(); URL.revokeObjectURL(url);
  };

  const summary = preview?.summary;
  return <section className={`card ${styles.section}`} aria-labelledby="clubmanager-reconciliation-title">
    <span className="eyebrow">MIGRATION RECONCILIATION</span>
    <h2 id="clubmanager-reconciliation-title">Club Manager source review</h2>
    <p className="muted">Select the original backups, structured member extracts, recurring schedules, payment methods and PaymentMethods exports together. This validates source shape, branch identity and coverage locally. It does not write to R12 or change membership, access or collections.</p>
    <label className={styles.upload}>Source files<input type="file" multiple accept=".json,.csv,application/json,text/csv" onChange={event => void load(event.currentTarget.files)} /></label>
    {busy ? <p role="status">Analysing source files…</p> : null}
    {message ? <p role="status">{message}</p> : null}
    {summary ? <>
      <div className={styles.metrics} aria-label="Source coverage totals">
        <div><strong>{number(summary.memberRows)}</strong><span>unique legacy identities</span></div>
        <div><strong>{number(summary.rotherhamRows)} / {number(summary.carltonRows)}</strong><span>Rotherham / Carlton</span></div>
        <div><strong>{reportCount(summary.operatorConfirmedActiveFilterRows)} / {reportCount(summary.outsideActiveRows)}</strong><span>confirmed Active-filter count / remaining records</span></div>
        <div><strong>{number(summary.activeIndexRows)} / {reportCount(summary.activeFilterIdentityCoverageGap)}</strong><span>filter identities in source / Rotherham identities needing index</span></div>
        <div><strong>{number(summary.scheduleRows)}</strong><span>recurring instruction rows</span></div>
        <div><strong>{number(summary.paymentMethodRows)}</strong><span>payment method rows</span></div>
        <div><strong>{number(summary.historicalPaymentEvidenceRows)} / {number(summary.futurePaymentRows)}</strong><span>historical evidence / future rows</span></div>
        <div><strong>{number(summary.historicalRowsWithReference)} / {number(summary.futureRowsWithReference)}</strong><span>rows with a source payment reference</span></div>
        <div><strong>{number(summary.membersWithMultipleActiveInstructions)}</strong><span>members with multiple Active instructions</span></div>
        <div><strong>{number(summary.activeInstructionsOutsideFilter)} / {number(summary.activeInstructionsFilterStatusUnknown)}</strong><span>outside filter / filter status unavailable by identity</span></div>
        <div><strong>{number(summary.activeInstructionsForExpiredMemberships)}</strong><span>Active instructions with expired dates</span></div>
        <div><strong>{number(summary.membersWithBothProviders)}</strong><span>members with fee methods at both providers</span></div>
        <div><strong>{number(summary.membersWithMultipleFeeMethods)}</strong><span>members with multiple legacy-usable fee methods</span></div>
        <div><strong>{number(summary.zeroValueInstructions)}</strong><span>zero-value schedule instructions</span></div>
        <div><strong>{number(summary.scheduleDateDisagreements)}</strong><span>CheckDate and NextDate differences</span></div>
      </div>
      <p className={styles.note}>The 222 Active-filter population is based on the operator-confirmed counts: Rotherham 120 and Carlton 102. The supplied Carlton Active index independently identifies its 102 members. Rotherham’s 120 identities cannot be matched from a standalone index because that source is absent; schedule or payment-method rows are not used as substitutes. “Usable” legacy method flags are claims from Club Manager, not provider authority.</p>
      <p className={styles.note}>Membership state values are preserved as exported. Numeric state codes are not translated because no authoritative code legend was supplied. Future payment CSVs cover overlapping date ranges; row counts below are source evidence counts, not unique obligations.</p>
      <div className={styles.toolbar}><h3>Exceptions requiring review</h3><button type="button" className="secondary" onClick={download}>Download aggregate report</button></div>
      {preview.summary.missingEvidenceSources.some(source => /Recurring Payment Schedules|Payment Methods|Remaining Member Arrangements/.test(source)) ? <p className={styles.note}>Stage only after selecting both venues’ recurring schedule, remaining arrangement and payment-method JSON sources. The source manifest will be stored with the existing schedule review batch.</p> : <div className={styles.toolbar}><p className={styles.note}>This stages recurrence and payment-method evidence into R12’s existing blocked schedule review queue. Exact provider ownership, payer, consent, current authority, obligations and collection cutoff remain unresolved until reviewed.</p><button type="button" className="primary" disabled={busy} onClick={() => void stageRecurringEvidence()}>{busy ? "Staging evidence…" : "Stage recurrence evidence for review"}</button></div>}
      {message.includes("Staged ") ? <p role="status">{message} <Link href={`/club/membership-billing/handover?org=${encodeURIComponent(organisationId)}`}>Open recurring schedule review</Link></p> : null}
      <ul className={styles.exceptions}>{preview.exceptions.map(item => <li key={item.code}><strong>{item.code.replaceAll("_", " ")} <span>{number(item.count)}</span></strong><p>{item.action}</p></li>)}</ul>
      {summary.missingEvidenceSources.length ? <div className={styles.missing}><strong>Evidence sources not found in this selection</strong><ul>{summary.missingEvidenceSources.map(item => <li key={item}>{item}</li>)}</ul></div> : null}
      <details><summary>Source manifest, hashes and extraction coverage</summary><div className={styles.tableWrap}><table><thead><tr><th>Source</th><th>Type</th><th>Venue / branch</th><th>Rows</th><th>Extracted</th><th>Complete</th><th>Issues</th><th>SHA-256</th></tr></thead><tbody>{preview.sources.map(source => <tr key={`${source.source}:${source.sha256}`}><td>{source.source}</td><td>{source.type.replaceAll("_", " ")}</td><td>{source.venue}{source.branchId ? ` · ${source.branchId}` : ""}</td><td>{number(source.rows)}</td><td>{source.extractedAt ?? "—"}</td><td>{source.complete == null ? "—" : source.complete ? "Yes" : "No"}</td><td>{number(source.errors)}</td><td><code>{source.sha256.slice(0, 12)}…</code></td></tr>)}</tbody></table></div></details>
      {preview.membershipTypes.length ? <details><summary>Membership product labels</summary><ul className={styles.labels}>{preview.membershipTypes.map(item => <li key={item.label}><span>{item.label}</span><strong>{number(item.count)}</strong></li>)}</ul></details> : null}
      {preview.structuredMemberTypes.length ? <details><summary>Structured-source MemberType labels</summary><p className={styles.note}>Club Manager MemberType is distinct from membership product and MembershipState. It does not grant an R12 membership or entitlement.</p><ul className={styles.labels}>{preview.structuredMemberTypes.map(item => <li key={item.label}><span>{item.label}</span><strong>{number(item.count)}</strong></li>)}</ul></details> : null}
      {preview.backupMemberTypes.length ? <details><summary>Original backup MemberType labels (not the live Active filter)</summary><p className={styles.note}>These are the backup export&apos;s MemberType values. They remain separate from membership state and the operator-confirmed live Active filter.</p><ul className={styles.labels}>{preview.backupMemberTypes.map(item => <li key={item.label}><span>{item.label}</span><strong>{number(item.count)}</strong></li>)}</ul></details> : null}
      {preview.membershipStates.length ? <details><summary>Membership state labels</summary><ul className={styles.labels}>{preview.membershipStates.map(item => <li key={item.label}><span>{item.label}</span><strong>{number(item.count)}</strong></li>)}</ul></details> : null}
      {preview.scheduleStatuses.length ? <details><summary>Recurring status and cadence counts</summary><p className={styles.note}>Cadence</p><ul className={styles.labels}>{preview.scheduleCadences.map(item => <li key={item.label}><span>{item.label}</span><strong>{number(item.count)}</strong></li>)}</ul><p className={styles.note}>Source status</p><ul className={styles.labels}>{preview.scheduleStatuses.map(item => <li key={item.label}><span>{item.label}</span><strong>{number(item.count)}</strong></li>)}</ul></details> : null}
      {preview.methodGateways.length ? <details><summary>Payment method providers and purposes</summary><ul className={styles.labels}>{preview.methodGateways.map(item => <li key={item.label}><span>{item.label}</span><strong>{number(item.count)}</strong></li>)}</ul><ul className={styles.labels}>{preview.methodPurposes.map(item => <li key={item.label}><span>{item.label}</span><strong>{number(item.count)}</strong></li>)}</ul></details> : null}
      <p className={styles.safety}>No source row is classified as paid, collectible or entitled from its product label alone. Historical payment exports are evidence for exact-reference reconciliation with existing R12 ledger records; they are not additional revenue. Repeat the same files to reproduce the same source hashes and counts.</p>
    </> : null}
  </section>;
}
