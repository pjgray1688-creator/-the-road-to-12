"use client";

import { useState, useTransition } from "react";
import { approveStripeCustomerIdentityAction, approveStripeCustomerIdentityBatchAction, importStripeFinancialHistoryAction, readStripeCustomerMatchingAction, readStripeMembershipReconciliationAction } from "@/app/club/payments/stripe-reconciliation/actions";
import { stripeApprovalBatches } from "@/lib/stripe-customer-matching";
import { LegacyMembershipCoverageReview } from "@/components/legacy-membership-coverage-review";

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
  const refreshMatching = async () => setMatching(await readStripeCustomerMatchingAction(organisationId));
  const runMatching = () => startTransition(async () => { await refreshMatching(); });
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
    <details className="stripe-recon-accordion">
      <summary><strong>Import historical Stripe financial events from both accounts</strong></summary>
      <p>Imports payment, failure, refund, dispute, fee and payout evidence. Stripe is read only; the import writes audited R12 reconciliation records.</p>
      <label>Reconciliation evidence and reason<textarea value={importReason} onChange={event => setImportReason(event.target.value)} minLength={10} maxLength={500} /></label>
      <button type="button" className="primary" disabled={pending || importReason.trim().length < 10} onClick={() => {
        if (!window.confirm("Import the complete read-only financial history from both Stripe accounts into R12? This writes only audited R12 reconciliation records.")) return;
        startTransition(async () => setImportResult(await importStripeFinancialHistoryAction({ organisationId, reason: importReason })));
      }}>{pending ? "Reading and importing Stripe history…" : "Import both Stripe accounts"}</button>
      {importResult && !importResult.ok ? <p role="alert">{importResult.error}</p> : null}
      {importResult?.ok ? <div className="club-list" role="status">{importResult.accounts.map(account => <article className="club-detail-row" key={account.account}>
        <strong>{account.account === "madhouse_franchise" ? "Madhouse Franchise" : "Madhouse Products & Services"}</strong>
        {account.error ? <p role="alert">Import paused: {account.error}</p> : <div className="club-list" aria-label={`${account.account} import counters`}>
          {[["Provider events",account.records],["Added",account.inserted],["Updated",account.updated],["Unchanged",account.unchanged],["Already represented in R12",account.deduplicated],["Allocated to customer",account.linked],["Awaiting matching",account.unallocated],["Failed",account.failed]].map(([label,value])=><div className="club-detail-row" key={label}><span>{label}</span><strong>{value}</strong></div>)}
        </div>}
        {account.coverageNeedsReview ? <details><summary>Membership coverage held for review ({account.coverageNeedsReview})</summary><p>Verify the exact member, household payer, historical amount and billing period before allocating coverage.</p>{account.coverageReviews?.map(row => <article className="club-detail-row" key={row.reference}><span><strong>{row.reference}</strong><small>{row.reason}</small></span>{row.candidateMembershipIds.length ? <LegacyMembershipCoverageReview organisationId={organisationId} provider="stripe" account={account.account} transactionReference={row.reference} reason={importReason}/> : <small>Resolve the exact provider customer identity or historical contract evidence, then import again. No membership was changed.</small>}</article>)}</details> : null}
        {account.coverageAllocated ? <p role="status">Membership paid-through dates and linked household entitlements updated for {account.coverageAllocated} verified recurring payment(s).</p> : null}
        {account.failedRecords?.length ? <details><summary>Failures ({account.failedRecords.length})</summary><ul>{account.failedRecords.map(row=><li key={row.reference}><strong>{row.reference}</strong> · {row.message} <code>{row.code}</code></li>)}</ul><button type="button" className="secondary" disabled={pending || importReason.trim().length < 10} onClick={() => startTransition(async () => setImportResult(await importStripeFinancialHistoryAction({ organisationId, reason: importReason, retryReferences: account.failedRecords!.map(row => ({ account: account.account, reference: row.reference })) })))}>{pending ? "Retrying failed events…" : "Retry failed events"}</button></details> : null}
      </article>)}</div> : null}
    </details>
    <details className="stripe-recon-accordion">
      <summary><strong>Review existing Stripe customer matches</strong></summary>
      <p>Evidence is rechecked before saving. A customer link allocates history only; it grants no billing authority, membership or access.</p>
      <button type="button" className="secondary" disabled={pending} onClick={runMatching}>{pending ? "Reading both Stripe accounts…" : "Find unlinked Stripe customers"}</button>
      {matching && !matching.ok ? <p role="alert">{matching.error}</p> : null}
      {matching?.ok ? <>
        <p className="muted">R12 customer profiles: {matching.profileCount} · approved Stripe customer links: {matching.linkedCustomerCount}</p>
        {matching.accounts.map(account => <StripeBulkCustomerReview key={account.account} organisationId={organisationId} account={account}
          choices={matching.customerChoices} onComplete={refreshMatching}/>)}
      </> : null}
    </details>
  </section>;
}

type StripeMatchingSuccess = Extract<Awaited<ReturnType<typeof readStripeCustomerMatchingAction>>, { ok: true }>;
type StripeMatchingAccount = StripeMatchingSuccess["accounts"][number];
type ApprovalResult = Awaited<ReturnType<typeof approveStripeCustomerIdentityBatchAction>>["results"][number];
type ApprovalOutcome = { ok: boolean; error?: string; results: ApprovalResult[] };
function StripeBulkCustomerReview({ organisationId, account, choices, onComplete }: {
  organisationId: string; account: StripeMatchingAccount;
  choices: StripeMatchingSuccess["customerChoices"]; onComplete: () => void;
}) {
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("all");
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<Record<string, string>>({});
  const [reason, setReason] = useState("");
  const [pending, startTransition] = useTransition();
  const [outcome, setOutcome] = useState<ApprovalOutcome | null>(null);
  const [progress, setProgress] = useState<{ total: number; completed: number; batch: number; batches: number; approved: number; failed: number } | null>(null);
  const title = account.account === "madhouse_franchise" ? "Madhouse Franchise" : "Madhouse Products & Services";
  if (!account.complete) return <section className="stripe-recon-account"><h3>{title}</h3><p role="alert">{account.error}</p></section>;
  const customers = account.customers;
  const eligible = customers.filter(row => row.bulkEligible);
  const filtered = customers.filter(row => (status === "all" || (status === "eligible" ? row.bulkEligible : !row.bulkEligible))
    && `${row.name ?? ""} ${row.email ?? ""} ${row.providerCustomerReference}`.toLocaleLowerCase("en-GB").includes(query.trim().toLocaleLowerCase("en-GB")));
  const pages = Math.max(1, Math.ceil(filtered.length / 20));
  const currentPage = Math.min(page, pages);
  const shown = filtered.slice((currentPage - 1) * 20, currentPage * 20);
  const chosen = Object.entries(selected);
  const submitSelected = (entries: Array<[string, string]>) => {
    const approvals = entries.map(([providerCustomerReference, customerId]) => ({ account: account.account, providerCustomerReference, customerId }));
    const batches = stripeApprovalBatches(approvals);
    if (!batches.length || !window.confirm(`Recheck and approve all ${approvals.length} selected Stripe identities in batches of up to 25? This links historical finance records only.`)) return;
    startTransition(async () => {
      const allResults: ApprovalResult[] = [];
      let completed = 0;
      setOutcome(null);
      setProgress({ total: approvals.length, completed: 0, batch: 0, batches: batches.length, approved: 0, failed: 0 });
      for (const [index, batch] of batches.entries()) {
        let result: Awaited<ReturnType<typeof approveStripeCustomerIdentityBatchAction>>;
        try {
          result = await approveStripeCustomerIdentityBatchAction({ organisationId, reason, approvals: batch });
        } catch {
          result = { ok: false, error: "The server action did not complete; retry the remaining selected records.", results: [] };
        }
        const batchResults: ApprovalResult[] = result.ok ? result.results : batch.map(row => ({
          ...row, ok: false, error: result.error ?? "This batch could not be processed.",
        }));
        allResults.push(...batchResults);
        completed += batch.length;
        setOutcome({ ok: true, results: [...allResults] });
        setSelected(current => Object.fromEntries(Object.entries(current).filter(([reference]) => !batchResults.some(row => row.providerCustomerReference === reference && row.ok))));
        setProgress({ total: approvals.length, completed, batch: index + 1, batches: batches.length,
          approved: allResults.filter(row => row.ok).length, failed: allResults.filter(row => !row.ok).length });
        if (!result.ok) {
          const unprocessed = batches.slice(index + 1).flat().map(row => ({ ...row, ok: false, error: "Not attempted because the preceding batch could not be authorized or revalidated." }));
          allResults.push(...unprocessed);
          setOutcome({ ok: true, results: [...allResults] });
          setSelected(current => ({ ...current, ...Object.fromEntries(unprocessed.map(row => [row.providerCustomerReference, row.customerId])) }));
          setProgress(current => current ? { ...current, failed: allResults.filter(row => !row.ok).length } : current);
          break;
        }
      }
      if (allResults.some(row => row.ok)) {
        try { await onComplete(); }
        catch { setOutcome(current => current ? { ...current, error: "Approvals were saved, but the refreshed matching list could not be loaded. Use Find unlinked Stripe customers to refresh it." } : current); }
      }
    });
  };
  return <section className="stripe-recon-account">
    <div className="stripe-recon-account-head"><div><h3>{title}</h3><p>{customers.length} unlinked identities · {eligible.length} evidence eligible for bulk review</p></div>
      <div className="stripe-recon-summary-card"><span>Historical transactions</span><strong>{customers.reduce((sum, row) => sum + row.historicalTransactionCount, 0).toLocaleString("en-GB")}</strong></div></div>
    {!customers.length ? <p>No unlinked Stripe customers. The account read is complete.</p> : <>
      <div className="stripe-recon-toolbar"><label>Search<input value={query} disabled={pending} onChange={event => { setQuery(event.target.value); setPage(1); }}/></label>
        <label>Matching status<select value={status} disabled={pending} onChange={event => { setStatus(event.target.value); setPage(1); }}><option value="all">All identities</option><option value="eligible">Bulk eligible</option><option value="manual">Manual review</option></select></label>
        <button type="button" className="secondary" disabled={pending} onClick={() => setSelected(Object.fromEntries(eligible.map(row => [row.providerCustomerReference, row.candidates[0].customerId])))}>Select all eligible ({eligible.length})</button>
        <button type="button" className="secondary" disabled={pending} onClick={() => setSelected({})}>Clear selection</button>
      </div>
      <div className="stripe-recon-status-tabs" role="group" aria-label={`${title} match status`}>
        {([["all", `All (${customers.length})`], ["eligible", `Eligible (${eligible.length})`], ["manual", `Manual review (${customers.length - eligible.length})`]] as const).map(([key, label]) => <button type="button" key={key} className="secondary" aria-pressed={status === key} onClick={() => { setStatus(key); setPage(1); }}>{label}</button>)}
      </div>
      <p className="muted">Selected: {chosen.length} · approval batches are limited to 25.</p>
      <div className="stripe-recon-customer-list">{shown.map(provider => <article className="stripe-recon-customer" key={provider.providerCustomerReference}>
        {provider.bulkEligible ? <label className="stripe-recon-select"><input type="checkbox" disabled={pending} checked={Boolean(selected[provider.providerCustomerReference])} onChange={event => setSelected(current => {
          const next = { ...current }; if (event.target.checked) next[provider.providerCustomerReference] = provider.candidates[0].customerId; else delete next[provider.providerCustomerReference]; return next;
        })}/><span>Select</span></label> : <span className="stripe-recon-manual">Manual review</span>}
        <div className="stripe-recon-customer-main"><strong>{provider.name || "Unnamed customer"}</strong><span>{maskEmail(provider.email)} · {provider.providerCustomerReference}</span>
          <small>Evidence: {provider.confidence.replaceAll("_", " ")} · {provider.bulkEligibilityReason}</small><small>{provider.historicalTransactionCount} historical transactions</small>
          {provider.candidates.map(candidate => <small key={candidate.customerId}>{candidate.customerName}: {candidate.evidence.join(" · ")}{candidate.householdPayerReview ? " · household review" : ""}{candidate.ambiguous ? " · ambiguous" : ""}</small>)}
        </div>
        {provider.bulkEligible ? <strong className="stripe-recon-customer-target">→ {provider.candidates[0].customerName}</strong> : <StripeCustomerMatchReview organisationId={organisationId} account={account.account} provider={provider} choices={choices} onComplete={onComplete}/>}
      </article>)}</div>
      <nav className="club-finance-provider-pagination" aria-label={`${title} customer pages`}><button type="button" className="secondary" disabled={currentPage <= 1} onClick={() => setPage(currentPage - 1)}>Previous</button><span>Page {currentPage} of {pages} · {filtered.length} records</span><button type="button" className="secondary" disabled={currentPage >= pages} onClick={() => setPage(currentPage + 1)}>Next</button></nav>
      <label>Approval evidence and reason<textarea disabled={pending} value={reason} minLength={10} maxLength={500} onChange={event => setReason(event.target.value)}/></label>
      {chosen.length && reason.trim().length >= 10 ? <button type="button" className="primary" disabled={pending} onClick={() => submitSelected(chosen)}>{pending ? "Rechecking identities…" : `Approve all selected (${chosen.length})`}</button> : null}
      {progress ? <div role="status" aria-live="polite"><strong>{progress.completed} of {progress.total} processed · batch {progress.batch} of {progress.batches}</strong><p>{progress.approved} approved · {progress.failed} failed</p></div> : null}
      {outcome ? <div role={outcome.ok ? "status" : "alert"}><strong>{outcome.results.filter(row => row.ok).length} approved · {outcome.results.filter(row => !row.ok).length} failed</strong>{outcome.error ? <p>{outcome.error}</p> : null}<p>{outcome.results.map(row => `${row.providerCustomerReference}: ${row.ok ? "approved" : `${row.error ?? "failed"}${row.code ? ` (${row.code})` : ""}`}`).join(" · ")}</p>
        {outcome.results.some(row => !row.ok) ? <button type="button" className="secondary" disabled={pending} onClick={() => submitSelected(outcome.results.filter(row => !row.ok).map(row => [row.providerCustomerReference, selected[row.providerCustomerReference] ?? ""] as [string, string]))}>Retry failed records</button> : null}</div> : null}
    </>}
  </section>;
}

function stripeAccountLabel(account: "madhouse_franchise" | "madhouse_products_services") {
  return account === "madhouse_franchise" ? "Madhouse Franchise" : "Madhouse Products & Services";
}

function StripeCustomerMatchReview({ organisationId, account, provider, choices, onComplete }: {
  organisationId: string;
  account: "madhouse_franchise" | "madhouse_products_services";
  provider: { providerCustomerReference: string; name: string | null; email: string | null; historicalTransactionCount: number; candidates: Array<{ customerId: string; customerName: string; evidence: string[]; sourceIdentifiers: string[]; matchBasis: "provider_member_metadata" | "imported_provider_references" | "corroborated_identity" | "manual_verified"; householdPayerReview: boolean; venueCorroborated: boolean; ambiguous: boolean }> };
  choices: Array<{ customerId: string; displayName: string; email: string | null; sourceIdentifiers: string[]; venues: string[]; householdReview: boolean }>;
  onComplete: () => void;
}) {
  const [customerId, setCustomerId] = useState(provider.candidates.length === 1 ? provider.candidates[0].customerId : "");
  const [customerSearch, setCustomerSearch] = useState("");
  const [reason, setReason] = useState("");
  const [message, setMessage] = useState("");
  const [pending, startTransition] = useTransition();
  const selectedCandidate = provider.candidates.find(candidate => candidate.customerId === customerId);
  return <details className="club-detail-row">
    <summary><strong>{provider.name || "Unnamed Stripe customer"}</strong> · {maskEmail(provider.email)} · {provider.providerCustomerReference} · {provider.historicalTransactionCount} historical transactions · {provider.candidates.length} suggested R12 matches</summary>
    {provider.candidates.length === 0 ? <p>No corroborated identity candidate was found. Search the R12 customer list and use a manual match only after independent manager review.</p> : <ul>{provider.candidates.map(candidate => <li key={candidate.customerId}>{candidate.customerName}: {candidate.evidence.join(" · ")}{candidate.sourceIdentifiers.length ? ` · context only: ${candidate.sourceIdentifiers.join(", ")}` : ""}{candidate.ambiguous ? " · ambiguous identity; compare all candidates before approval" : ""}{candidate.householdPayerReview ? " · household payer needs individual review" : ""}</li>)}</ul>}
    <label>Find R12 customer<input value={customerSearch} onChange={event => setCustomerSearch(event.target.value)} placeholder="Name, email or source identifier" /></label>
    <label>R12 customer<select value={customerId} onChange={event => setCustomerId(event.target.value)}><option value="">Choose a customer after review</option>{choices.filter(choice => `${choice.displayName} ${choice.email ?? ""} ${choice.sourceIdentifiers.join(" ")}`.toLocaleLowerCase("en-GB").includes(customerSearch.trim().toLocaleLowerCase("en-GB"))).map(choice => <option key={choice.customerId} value={choice.customerId}>{choice.displayName}{choice.email ? ` · ${choice.email}` : ""}{choice.venues.length ? ` · ${choice.venues.join("/")}` : ""}{choice.sourceIdentifiers.length ? ` · ${choice.sourceIdentifiers.join("/")}` : ""}{choice.householdReview ? " · household review" : ""}</option>)}</select></label>
    <label>Review evidence and reason<textarea value={reason} onChange={event => setReason(event.target.value)} minLength={10} maxLength={500}/></label>
    <button type="button" className="primary" disabled={pending || !customerId || reason.trim().length < 10} onClick={() => {
      if (!window.confirm("Approve this account-specific Stripe customer identity link? This allocates historical events to the selected R12 customer but does not assign a membership or activate collections.")) return;
      startTransition(async () => {
        const result = await approveStripeCustomerIdentityAction({ organisationId, account,
          providerCustomerReference: provider.providerCustomerReference, customerId,
          matchBasis: selectedCandidate?.matchBasis ?? "manual_verified", reason });
        setMessage(result.ok ? `Customer link approved and audited. ${result.transactionsAssociated} historical transactions allocated${result.alreadyLinked ? " (link already existed)" : ""}.` : `${result.error}${"code" in result ? ` (diagnostic ${result.code})` : ""}`);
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
