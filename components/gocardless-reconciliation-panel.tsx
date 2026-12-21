"use client";

import { useState, useTransition } from "react";
import {
  approveMandateOnlyGoCardlessMappings,
  approveGoCardlessCustomerIdentity,
  bulkApproveGoCardlessCustomerIdentities,
  importGoCardlessFinancialTransactions,
  readGoCardlessReconciliationAction,
  registerExternalGoCardlessArrangement,
} from "@/app/club/payments/gocardless-reconciliation/actions";
import { LegacyMembershipCoverageReview } from "@/components/legacy-membership-coverage-review";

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
        providerPlanReference: candidate.providerPlanReference, amountMinor: candidate.amountMinor,
        currency: candidate.currency, frequency: candidate.frequency, nextDueAt: candidate.nextDueAt, reason,
      });
      setMessage(result.ok ? (result.alreadyRegistered ? "This contract was already registered." : "Existing contract registered as externally managed; R12 collections remain blocked.") : result.error);
      if (result.ok) onComplete();
    })}>{pending ? "Verifying and saving…" : "Register existing arrangement"}</button>
    {message ? <p role="status">{message}</p> : null}
  </details>;
}

function BulkMandateOnlyApproval({ organisationId, candidates, choices, onComplete }: {
  organisationId: string;
  candidates: NonNullable<Extract<Result, { ok: true }> ["mandateOnlyCandidates"]>;
  choices: NonNullable<Extract<Result, { ok: true }> ["memberChoices"]>;
  onComplete: () => void;
}) {
  const [selected, setSelected] = useState<Record<string, boolean>>({});
  const [reason, setReason] = useState("");
  const [message, setMessage] = useState("");
  const [pending, startTransition] = useTransition();
  const eligible = candidates.flatMap(candidate => {
    const memberChoices = choices.filter(row => row.customerId === candidate.importedCustomerId);
    return memberChoices.length === 1 ? [{ candidate, choice: memberChoices[0] }] : [];
  });
  const selectionKey = (candidate: typeof eligible[number]["candidate"]) => `${candidate.account}:${candidate.mandateReference}`;
  const selectedRows = eligible.filter(row => selected[selectionKey(row.candidate)]);
  if (eligible.length === 0) return null;
  return <details className="club-detail-row">
    <summary><strong>Bulk approve exact Club Manager mandate matches</strong> · {eligible.length} eligible for review</summary>
    <p>Only candidates with one exact imported Club customer and one active held membership appear here. Check the member, source reference, contract amount and cadence before selecting. Household, duplicate and ambiguous cases remain individual-review exceptions.</p>
    <div className="club-list">{eligible.map(({ candidate, choice }) => <label key={selectionKey(candidate)} className="club-detail-row">
      <input type="checkbox" checked={Boolean(selected[selectionKey(candidate)])} onChange={event => setSelected(current => ({ ...current, [selectionKey(candidate)]: event.target.checked }))} />
    <span><strong>{candidate.account} · {choice.name}</strong> · {candidate.legacyReference} · {choice.productName}<small>{candidate.identityEvidence === "verified_provider_metadata" ? "Exact ClubManager MemberId in GoCardless metadata · venue and identity require manager confirmation · " : "Exact retained provider references · manager confirmation required · "}{candidate.mandateReference} · {money(candidate.amountMinor, candidate.currency)} {candidate.frequency} · next due {candidate.nextDueAt.slice(0, 10)}</small></span>
    </label>)}</div>
    <label>Review evidence and reason<textarea value={reason} onChange={event => setReason(event.target.value)} minLength={10} maxLength={500} /></label>
    <button type="button" className="primary" disabled={pending || selectedRows.length === 0 || reason.trim().length < 10} onClick={() => {
      if (!window.confirm(`Approve and record ${selectedRows.length} reviewed external mandate-to-membership mappings? This does not schedule or collect payments.`)) return;
      startTransition(async () => {
        setMessage("");
        const outcome = await approveMandateOnlyGoCardlessMappings({
          organisationId, reason,
          selections: selectedRows.map(({ candidate, choice }) => ({
            account: candidate.account, customerId: choice.customerId, membershipId: choice.membershipId,
            importedCustomerId: candidate.importedCustomerId,
            providerCustomerReference: candidate.customerReference, providerMandateReference: candidate.mandateReference,
            amountMinor: candidate.amountMinor, currency: candidate.currency, frequency: candidate.frequency,
            nextDueAt: candidate.nextDueAt,
          })),
        });
        setMessage(outcome.ok
          ? `${outcome.registered} registered · ${outcome.alreadyRegistered} already registered · ${outcome.failed} failed${outcome.failureCodes.length ? ` (${outcome.failureCodes.join(", ")})` : ""}`
          : outcome.error);
        if (outcome.ok && outcome.failed === 0) { setSelected({}); onComplete(); }
      });
    }}>{pending ? "Rechecking and saving…" : `Approve selected (${selectedRows.length})`}</button>
    {message ? <p role="status">{message}</p> : null}
  </details>;
}

export function GoCardlessReconciliationPanel({ organisationId }: { organisationId: string }) {
  const [result, setResult] = useState<Result | null>(null);
  const [pending, startTransition] = useTransition();
  const [importReason, setImportReason] = useState("");
  const [importResult, setImportResult] = useState<Awaited<ReturnType<typeof importGoCardlessFinancialTransactions>> | null>(null);
  const run = () => startTransition(async () => setResult(await readGoCardlessReconciliationAction(organisationId)));
  return <section className="club-list" aria-live="polite">
    <p>Retrieve live records from both accounts. Mapping and transaction imports require a separate audited manager action. R12 will not create or replace provider mandates or collections.</p>
    <p role="note"><strong>Club Manager remains the collection scheduler.</strong> An active GoCardless mandate does not prove a future payment is scheduled. Keep Club Manager in service until its schedule is transferred to an approved system and the first scheduled collection is verified; R12 collections remain disabled.</p>
    <button type="button" className="primary" onClick={run} disabled={pending}>{pending ? "Retrieving account records…" : "Retrieve and compare records"}</button>
    {result && !result.ok ? <div role="alert"><strong>Reconciliation could not run</strong><p>{result.error}</p>{"matchingSummary" in result && result.matchingSummary ? <MatchingSummary summary={result.matchingSummary}/> : null}{"accounts" in result && result.accounts ? <div className="club-list">{result.accounts.map(account => <div className="club-detail-row" key={account.account}><strong>{account.account === "carlton" ? "Carlton" : "Rotherham"}</strong><span>{account.resources ? `Customers ${account.resources.customers} · Mandates ${account.resources.mandates} · Subscriptions ${account.resources.subscriptions} · Payments ${account.resources.payments}` : account.error ?? (account.configured ? "Configured" : "Not configured")}<small>{account.reads ? `HTTP ${account.reads.customers.httpStatus}/${account.reads.mandates.httpStatus}/${account.reads.subscriptions.httpStatus}/${account.reads.payments.httpStatus} · pages ${account.reads.customers.pages}/${account.reads.mandates.pages}/${account.reads.subscriptions.pages}/${account.reads.payments.pages}` : account.error ? "Provider response status unavailable" : "Not retrieved"}</small></span></div>)}</div> : null}{"providerGroups" in result && result.providerGroups ? <ProviderCustomerGroups groups={result.providerGroups} organisationId={organisationId} choices={[]} onComplete={run}/> : null}</div> : null}
    {result?.ok ? <>
      <p className="muted">Retrieved {new Date(result.checkedAt).toLocaleString("en-GB")} · build {result.deployment}</p>
      {result.matchingSummary ? <MatchingSummary summary={result.matchingSummary}/> : null}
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
      {result.identityLinksAvailable === false ? <div role="alert"><strong>Member-link status unavailable</strong><p>Provider identity links could not be verified. Refresh before approving any customer matches.</p></div> : null}
      {result.membershipChoicesAvailable ? result.importCandidates.map(candidate => <ExternalArrangementForm key={`${candidate.account}:${candidate.providerPlanReference}`} organisationId={organisationId} candidate={candidate} choices={result.memberChoices} onComplete={run} />) : null}
      {result.membershipChoicesAvailable ? <BulkMandateOnlyApproval organisationId={organisationId} candidates={result.mandateOnlyCandidates} choices={result.memberChoices} onComplete={run} /> : null}
      <details className="club-detail-row"><summary><strong>Import provider payment history</strong></summary>
        <p>Import current transaction states from both read-only accounts. Verified customer links allocate payment history to a member; verified mandate arrangements additionally allocate it to a membership. Unmatched and ambiguous transactions remain unallocated for review. Reimporting updates the existing provider transaction record. No membership coverage, access, collection, mandate or subscription is created.</p>
        <label>Reconciliation reason<textarea value={importReason} onChange={event => setImportReason(event.target.value)} minLength={10} maxLength={500} /></label>
        <button type="button" className="primary" disabled={pending || importReason.trim().length < 10} onClick={() => {
          if (!window.confirm("Import the current provider payment records from Carlton and Rotherham into R12? This will not initiate collections or change membership coverage.")) return;
          startTransition(async () => {
            const outcome = await importGoCardlessFinancialTransactions({ organisationId, reason: importReason });
            setImportResult(outcome);
            if (outcome.ok) run();
          });
        }}>{pending ? "Importing provider records…" : "Import both accounts"}</button>
        {importResult ? importResult.ok ? <div role="status">{importResult.accounts.map(row => <div key={row.account}><p>{row.account}: {row.providerReadFailed ? `provider read failed (${row.failureCode}); no snapshot imported` : `${row.imported} imported · ${row.updated} updated · ${row.linked} allocated to verified customer identities · ${row.unallocated} retained unallocated · ${row.unchanged} unchanged · ${row.failed} failed${row.failureCode ? ` (${row.failureCode})` : ""} · ${row.coverageAllocated ?? 0} verified membership periods allocated · ${row.coverageNeedsReview ?? 0} held for membership review`}</p>{row.coverageReviews?.length ? <details><summary>Membership payment matches to review ({row.coverageReviews.length})</summary>{row.coverageReviews.map(item => <article className="club-detail-row" key={item.reference}><span><strong>{item.reference}</strong><small>{label(item.reason)}</small></span>{item.candidateMembershipIds.length ? <LegacyMembershipCoverageReview organisationId={organisationId} provider="gocardless" account={row.account} transactionReference={item.reference} reason={importReason}/> : <small>Resolve the exact customer identity, mandate or contract evidence, then import again. No membership was changed.</small>}</article>)}</details> : null}{row.validationFailures && Object.keys(row.validationFailures).length ? <p className="muted">Rejected record checks: {Object.entries(row.validationFailures).map(([reason, count]) => `${label(reason)} ${count}`).join(" · ")}</p> : null}</div>)}</div> : <p role="alert">{importResult.error}</p> : null}
      </details>
      <p className="muted">Customer names and masked contact details are shown to authorised managers to support verification. Exact imported references identify a source profile but do not create an account link or billing arrangement.</p>
      <BulkProviderIdentityApproval organisationId={organisationId} groups={result.providerGroups} onComplete={run}/>
      <ProviderCustomerGroups groups={result.providerGroups} organisationId={organisationId} choices={result.memberChoices} onComplete={run}/>
    </> : null}
  </section>;
}

function BulkProviderIdentityApproval({ organisationId, groups, onComplete }: { organisationId: string; groups: NonNullable<Extract<Result, { ok: true }> ["providerGroups"]>; onComplete: () => void }) {
  const [selected, setSelected] = useState<Record<string, boolean>>({});
  const [reason, setReason] = useState("");
  const [message, setMessage] = useState("");
  const [pending, startTransition] = useTransition();
  type Entry = { group: typeof groups[number]; candidate: typeof groups[number]["identityCandidates"][number] };
  type CandidateGroup = { key: string; account: "carlton" | "rotherham"; customerId: string; memberLabel: string; evidence: string[]; entries: Entry[] };
  const candidateMap = new Map<string, CandidateGroup>();
  for (const group of groups) for (const candidate of group.identityCandidates.filter(row => row.bulkSafe || row.bulkReviewEligible)) {
    const key = candidate.identityGroupKey;
    const current = candidateMap.get(key) ?? { key, account: group.account, customerId: candidate.customerId, memberLabel: candidate.memberLabel, evidence: candidate.evidence, entries: [] };
    current.entries.push({ group, candidate }); candidateMap.set(key, current);
  }
  const candidates = [...candidateMap.values()];
  const selectedGroups = candidates.filter(candidate => selected[candidate.key] && !candidate.entries.some(({ group }) => group.linkedCustomerId && group.linkedCustomerId !== candidate.customerId));
  const selections = selectedGroups.flatMap(candidate => candidate.entries.filter(({ group }) => group.linkedCustomerId !== candidate.customerId)
    .map(({ group, candidate: match }) => ({ account: candidate.account, providerCustomerReference: group.customerReference, customerId: candidate.customerId, matchBasis: match.matchBasis })));
  return <details className="club-detail-row"><summary><strong>Review member match suggestions and duplicate groups ({candidates.length})</strong></summary>
    <p>Provider records are grouped only after the server confirms the full provider email, normalized name, unique R12 identity and matching venue. Review the masked contact, payment totals, mandate statuses and every provider record before approval. Approval allocates historical payment records only; it does not change memberships, mandates or collection authority.</p>
    {candidates.length ? <><div className="club-detail-row"><button type="button" className="secondary" disabled={pending} onClick={() => setSelected(Object.fromEntries(candidates.map(candidate => [candidate.key, true])))}>Select all eligible ({candidates.length})</button><button type="button" className="secondary" disabled={pending || selections.length === 0} onClick={() => setSelected({})}>Clear selected ({selections.length})</button><span>{selections.length} provider records selected</span></div><div className="club-list">{candidates.map(candidate => {
      const conflictingLink = candidate.entries.some(({ group }) => group.linkedCustomerId && group.linkedCustomerId !== candidate.customerId);
      const newEntries = candidate.entries.filter(({ group }) => group.linkedCustomerId !== candidate.customerId);
      const linkedCount = candidate.entries.length - newEntries.length;
      return <div className="club-detail-row" key={candidate.key}><label>
        <input type="checkbox" disabled={pending || conflictingLink || newEntries.length === 0} checked={Boolean(selected[candidate.key])} onChange={event => setSelected(current => ({ ...current, [candidate.key]: event.target.checked }))}/>
        <span><strong>{candidate.account} · {candidate.memberLabel} · {candidate.entries.length} provider records</strong><small>{candidate.evidence.join(" · ")}</small></span>
      </label><ul>{candidate.entries.map(({ group }) => <li key={group.customerReference}>
        {group.customerReference} · {maskEmail(group.email)} · {group.linkedCustomerId === candidate.customerId ? "already approved" : "awaiting review"} · {group.paymentCount} historical payments
        {Object.entries(group.totalsByCurrency).map(([currency, total]) => ` · ${currency} paid out ${money(total.paidOutMinor, currency)}; other statuses ${money(total.otherStatusMinor, currency)}`)}
        · mandates {group.mandates.map(mandate => `${mandate.id} ${label(mandate.status)}`).join(", ") || "none"}
      </li>)}</ul>{linkedCount ? <p role="status">{linkedCount} provider record{linkedCount === 1 ? " is" : "s are"} already approved for this R12 member and will be preserved.</p> : null}{conflictingLink ? <p role="alert">At least one provider record is already linked to a different R12 member. Resolve that conflict separately; this group cannot be bulk approved.</p> : null}</div>;
    })}</div></> : <p>No unique, corroborated suggestions. Same-account duplicate provider records may share one verified R12 member; conflicting, household and venue-mismatched evidence remains held for individual review.</p>}
    <label>Audit reason<textarea value={reason} onChange={event => setReason(event.target.value)} minLength={10} maxLength={500}/></label>
    <button type="button" className="primary" disabled={pending || selections.length === 0 || reason.trim().length < 10} onClick={() => {
      if (!window.confirm(`Approve ${selections.length} selected and reviewed provider-customer links? Only payment history will be allocated; no membership or collection setting changes.`)) return;
      startTransition(async () => {
        const outcome = await bulkApproveGoCardlessCustomerIdentities({ organisationId, selections: selections.map(({ account, providerCustomerReference, customerId, matchBasis }) => ({ account, providerCustomerReference, customerId, matchBasis })), reason });
        setMessage(outcome.ok ? `${outcome.result.processed} processed · ${outcome.result.linked} linked · ${outcome.result.already_linked} already linked · ${outcome.result.transactions_associated} existing transactions associated · ${outcome.result.failed} failed${outcome.result.failures.length ? `: ${outcome.result.failures.map(row => `${row.account}/${row.providerCustomerReference} (${row.error})`).join("; ")}` : ""}` : outcome.error);
        if (outcome.ok) {
          const failedRecords = new Set(outcome.result.failures.map(row => `${row.account}:${row.providerCustomerReference}`));
          setSelected(Object.fromEntries(candidates.filter(candidate => candidate.entries.some(({ group }) => failedRecords.has(`${group.account}:${group.customerReference}`))).map(candidate => [candidate.key, true])));
          onComplete();
        }
      });
    }}>{pending ? `Rechecking and processing ${selections.length} reviewed matches…` : `Approve selected matches (${selections.length})`}</button>
    {pending ? <progress aria-label={`Processing ${selections.length} reviewed identity approvals`} /> : null}
    {message ? <p role="status">{message}</p> : null}
  </details>;
}

function MatchingSummary({ summary }: { summary: NonNullable<Extract<Result, { ok: true }>["matchingSummary"]> }) {
  const rows: Array<[string, number | null]> = [
    ["Club customer profiles retrieved", summary.clubCustomerProfilesRetrieved],
    ["Imported evidence rows retrieved", summary.importedEvidenceRowsRetrieved],
    ["Provider customers retrieved", summary.providerCustomersRetrieved],
    ["Existing identity links", summary.existingIdentityLinks],
    ["Exact identifier matches", summary.exactIdentifierMatches],
    ["Corroborated identity candidates", summary.corroboratedIdentityCandidates],
    ["Ambiguous matches", summary.ambiguousMatches],
    ["Shared Club customer email identities", summary.sharedEmailProfiles],
    ["Provider records in repeated name/email groups", summary.duplicateProviderCustomers],
    ["Potential duplicate identity groups (same account, full email and name)", summary.potentialDuplicateIdentityGroups],
    ["Additional provider records within those groups", summary.additionalProviderRecordsInDuplicateGroups],
    ["Household or payer conflicts", summary.householdOrPayerConflicts],
    ["Venue mismatches", summary.venueMismatches],
    ["Conflicting legacy identities", summary.conflictingLegacyIdentities],
    ["Conflicting imported identity or venue evidence", summary.conflictingImportedEvidence],
    ["Missing evidence", summary.missingEvidence],
    ["Unmatched customers", summary.unmatchedCustomers],
  ];
  return <section aria-label="Member matching summary" className="club-list">
    <h2>Member matching summary</h2>
    {!summary.complete ? <p role="alert">The complete identity dataset was not retrieved. Matching approval is paused until a successful refresh.</p> : null}
    {rows.map(([labelText, value]) => <div className="club-detail-row" key={labelText}><strong>{labelText}</strong><span>{value ?? "Unavailable"}</span></div>)}
  </section>;
}

function ProviderCustomerGroups({ groups, organisationId, choices, onComplete }: { groups: NonNullable<Extract<Result, { ok: true }> ["providerGroups"]>; organisationId: string; choices: NonNullable<Extract<Result, { ok: true }> ["memberChoices"]>; onComplete: () => void }) {
  const [showApproved, setShowApproved] = useState(false);
  const visibleGroups = groups.filter(group => showApproved || !group.linkedCustomerId);
  return <details><summary>Provider customers and payment history ({groups.filter(group=>!group.linkedCustomerId).length} pending · {groups.filter(group=>group.linkedCustomerId).length} approved)</summary><label><input type="checkbox" checked={showApproved} onChange={event=>setShowApproved(event.target.checked)}/> Show already approved identities</label><p className="muted">Pending groups need review. Eligible groups have a safe candidate. Selectable records are new provider identities; approved records are already allocated and hidden by default.</p><div className="club-list">{visibleGroups.map(group => <details className="club-detail-row" key={`${group.account}:${group.customerReference}`}>
    <summary><strong>{group.displayName ?? "Name unavailable"}</strong> · {group.account} · {maskEmail(group.email)}</summary>
    <p>Provider customer {group.customerReference}{group.sourceMatchState === "exact" && group.sourceCustomerId ? ` · exact imported Club identity · legacy member reference ${group.sourceLegacyReferences.length ? "verified" : "not retained"} · manager confirmation required` : group.sourceMatchState === "metadata_review" && group.sourceCustomerId ? " · possible imported Club identity from exact ClubManager MemberId metadata · manager confirmation required" : group.sourceMatchState === "conflict" ? " · conflicting imported customer or legacy references; individual review required" : " · no exact imported provider reference"}</p>
    {group.identityReviewState !== "candidate" ? <p role={group.identityReviewState === "ambiguous" ? "note" : undefined}>Identity review: {label(group.identityReviewState)}{group.identityReviewReason ? ` · ${group.identityReviewReason}` : ""}</p> : null}
    {group.linkedCustomerId ? <p role="status">Provider customer is linked to the verified R12 member {group.identityCandidates.find(candidate => candidate.customerId === group.linkedCustomerId)?.memberLabel ?? "profile"}. Its imported financial records are allocated to that member.</p> : null}
    {group.sourceMemberLabels.length ? <p>Imported member evidence: {group.sourceMemberLabels.join("; ")}{group.sourceMembershipNames.length ? ` · package ${group.sourceMembershipNames.join("; ")}` : ""}</p> : null}
    {group.sourceBillingAmounts.length || group.sourceBillingIntervals.length || group.sourceNextPaymentDates.length ? <p>Import-source billing evidence (not provider schedule confirmation): {group.sourceBillingAmounts.length ? `amount ${group.sourceBillingAmounts.join("; ")} · ` : ""}{group.sourceBillingIntervals.length ? `interval ${group.sourceBillingIntervals.join("; ")} · ` : ""}{group.sourceNextPaymentDates.length ? `next payment date ${group.sourceNextPaymentDates.join("; ")}` : ""}</p> : null}
    {group.sourceHouseholdReferences.length || group.sourcePayerReferences.length ? <p role="note">Household or payer evidence exists; this provider relationship requires individual verification before mapping.</p> : null}
    <p>{group.mandates.length} mandates · {group.paymentCount} payments{Object.entries(group.totalsByCurrency).map(([currency, totals]) => ` · ${currency}: paid out ${money(totals.paidOutMinor, currency)}; other statuses ${money(totals.otherStatusMinor, currency)} (not counted as received revenue)`)}</p>
    <p className="muted">Payments by status: {Object.entries(group.paymentStatusCounts).map(([status, count]) => `${label(status)} ${count}`).join(" · ") || "none"}</p>
    {!group.linkedCustomerId ? group.identityCandidates.filter(candidate => !candidate.bulkSafe && !candidate.bulkReviewEligible).map(candidate => <ProviderIdentityApproval key={candidate.customerId} organisationId={organisationId} account={group.account} providerCustomerReference={group.customerReference} candidate={candidate} onComplete={onComplete}/>) : null}
    {!group.linkedCustomerId ? <ManualProviderIdentityApproval organisationId={organisationId} account={group.account} providerCustomerReference={group.customerReference} choices={choices} onComplete={onComplete}/> : null}
    {group.mandates.length ? <ul>{group.mandates.map(mandate => <li key={mandate.id}>{mandate.id} · {label(mandate.status)}{mandate.sourceMatchState === "exact" ? ` · exact imported mandate/customer reference for ${mandate.sourceMemberLabels.join("; ") || mandate.sourceLegacyReferences.join(", ")}` : mandate.sourceMatchState === "conflict" ? " · conflicting source identity; manual review required" : " · no exact imported mandate reference"}</li>)}</ul> : <p>No mandate returned for this customer.</p>}
  </details>)}</div></details>;
}

function ManualProviderIdentityApproval({ organisationId, account, providerCustomerReference, choices, onComplete }: {
  organisationId: string; account: "carlton" | "rotherham"; providerCustomerReference: string;
  choices: NonNullable<Extract<Result, { ok: true }> ["memberChoices"]>; onComplete: () => void;
}) {
  const [customerId, setCustomerId] = useState("");
  const [reason, setReason] = useState("");
  const [message, setMessage] = useState("");
  const [pending, startTransition] = useTransition();
  return <details className="club-detail-row"><summary>Manual member selection</summary>
    <p>Use only when independent records identify the payer. Shared names, email addresses, households and third-party payers require individual evidence. Leaving this unresolved does not affect payment imports.</p>
    <label>R12 member<select value={customerId} onChange={event => setCustomerId(event.target.value)}><option value="">Choose a member after review</option>{choices.map(choice => <option key={choice.customerId} value={choice.customerId}>{choice.name} · {choice.productName}</option>)}</select></label>
    <label>Evidence and audit reason<textarea value={reason} onChange={event => setReason(event.target.value)} minLength={10} maxLength={500}/></label>
    <button type="button" className="secondary" disabled={pending || !customerId || reason.trim().length < 10} onClick={() => {
      if (!window.confirm("Link this provider identity to the selected R12 member based on your reviewed evidence?")) return;
      startTransition(async () => {
        const outcome = await approveGoCardlessCustomerIdentity({ organisationId, account, providerCustomerReference, customerId, matchBasis: "manual_verified", reason });
        setMessage(outcome.ok ? `${outcome.result.transactions_associated} existing transactions allocated.` : outcome.error);
        if (outcome.ok) onComplete();
      });
    }}>{pending ? "Rechecking and saving…" : "Approve manual member link"}</button>
    {message ? <p role="status">{message}</p> : null}
  </details>;
}

function ProviderIdentityApproval({ organisationId, account, providerCustomerReference, candidate, onComplete }: {
  organisationId: string; account: "carlton" | "rotherham"; providerCustomerReference: string;
  candidate: NonNullable<Extract<Result, { ok: true }> ["providerGroups"]>[number]["identityCandidates"][number]; onComplete: () => void;
}) {
  const [reason, setReason] = useState("");
  const [message, setMessage] = useState("");
  const [pending, startTransition] = useTransition();
  return <div className="club-detail-row"><span><strong>Suggested member: {candidate.memberLabel}</strong><small>{candidate.evidence.join(" · ")} · source reference {candidate.legacyReference ?? "not retained"}. Check member and household records before linking.</small></span>
    <label>Review reason<textarea value={reason} onChange={event => setReason(event.target.value)} minLength={10} maxLength={500}/></label>
    <button type="button" className="secondary" disabled={pending || reason.trim().length < 10} onClick={() => {
      if (!window.confirm(`Link this provider customer's payment history to ${candidate.memberLabel}? No membership coverage or payment authority will change.`)) return;
      startTransition(async () => {
        const outcome = await approveGoCardlessCustomerIdentity({ organisationId, account, providerCustomerReference, customerId: candidate.customerId, matchBasis: candidate.matchBasis, reason });
        setMessage(outcome.ok ? `${outcome.result.transactions_associated} existing transactions associated${outcome.result.already_linked ? " · already linked" : ""}.` : outcome.error);
        if (outcome.ok) onComplete();
      });
    }}>{pending ? "Saving…" : "Approve member match"}</button>
    {message ? <span role="status">{message}</span> : null}
  </div>;
}
