"use client";

import { useState, useTransition } from "react";
import { linkVerifiedGoCardlessArrangement, readGoCardlessReconciliationAction } from "@/app/club/payments/gocardless-reconciliation/actions";

type Result = Awaited<ReturnType<typeof readGoCardlessReconciliationAction>>;
const label = (value: string) => value.replaceAll("_", " ");

export function GoCardlessReconciliationPanel({ organisationId }: { organisationId: string }) {
  const [result, setResult] = useState<Result | null>(null);
  const [linkMessage, setLinkMessage] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [pending, startTransition] = useTransition();
  const run = () => startTransition(async () => setResult(await readGoCardlessReconciliationAction(organisationId)));
  const link = (account: "carlton" | "rotherham", arrangementId: string, providerMandateId: string) => startTransition(async () => {
    setLinkMessage(null);
    const linked = await linkVerifiedGoCardlessArrangement({ organisationId, account, arrangementId, providerMandateId, reason });
    setLinkMessage(linked.ok ? (linked.alreadyLinked ? "This arrangement was already linked to that account." : "Verified GoCardless account link saved and audited. No collection was created.") : linked.error);
    if (linked.ok) setResult(await readGoCardlessReconciliationAction(organisationId));
  });
  return <section className="club-list" aria-live="polite">
    <p>Read-only check of both GoCardless accounts against R12’s stored provider references. It does not create or change mandates, collections, payments or memberships.</p>
    <button type="button" className="primary" onClick={run} disabled={pending}>{pending ? "Retrieving account records…" : "Retrieve and compare records"}</button>
    {result && !result.ok ? <div role="alert"><strong>Reconciliation could not run</strong><p>{result.error}</p>{"accounts" in result && result.accounts ? <div className="club-list">{result.accounts.map(account=><div className="club-detail-row" key={account.account}><strong>{account.account === "carlton" ? "Carlton" : "Rotherham"}</strong><span>{account.error ?? (account.configured ? "Configured" : "Not configured")}</span></div>)}</div> : null}</div> : null}
    {result?.ok ? <>
      <div className="club-list">{result.accounts.map(account=><article className="club-detail-row" key={account.account}><strong>{account.account === "carlton" ? "Carlton" : "Rotherham"}</strong><span>Customers {account.resources?.customers ?? 0} · Mandates {account.resources?.mandates ?? 0} · Subscriptions {account.resources?.subscriptions ?? 0} · Payments {account.resources?.payments ?? 0}</span></article>)}</div>
      <div className="club-list"><div className="club-detail-row"><strong>R12 billing arrangements</strong><span>{result.localArrangementCount}</span></div><div className="club-detail-row"><strong>Exact reference matches</strong><span>{result.classificationCounts.matched}</span></div><div className="club-detail-row"><strong>Unlinked exact arrangements</strong><span>{result.classificationCounts.needsAccountLink}</span></div><div className="club-detail-row"><strong>Unmatched provider records</strong><span>{result.classificationCounts.unmatched}</span></div><div className="club-detail-row"><strong>Ambiguous; manual review</strong><span>{result.classificationCounts.ambiguous}</span></div></div>
      <p className="muted">{result.note} Only reference IDs and payment status are shown; customer names, emails and bank details are not retrieved into the page.</p>
      {linkMessage ? <p role="status">{linkMessage}</p> : null}
      <p className="muted">Linking is available only when one existing R12 arrangement matches one live customer and active mandate/subscription by exact references, with no other-account collision. It does not import payment history or change membership status/paid-through dates.</p>
      <details><summary>Review provider references ({result.matches.length}, maximum 500 shown)</summary><div className="club-list">{result.matches.map((row,index)=><div className="club-detail-row" key={`${row.resourceType}:${row.providerId}:${index}`}><span><strong>{label(row.resourceType)} · {row.status}</strong><small>{row.providerId}{row.localArrangementIds.length ? ` · R12 ${row.localArrangementIds.join(", ")}` : " · no exact R12 reference match"}{row.accountCollision ? " · ID exists in both accounts" : ""}</small>{row.resourceType === "mandate" && row.classification === "needs_account_link" && row.localArrangementIds.length === 1 ? <div className="club-list"><label>Audit reason<input value={reason} onChange={event=>setReason(event.target.value)} maxLength={500}/></label><button type="button" className="secondary" disabled={pending || reason.trim().length<10} onClick={()=>link(row.account,row.localArrangementIds[0],row.providerId)}>Link verified arrangement to {row.account === "carlton" ? "Carlton" : "Rotherham"}</button></div> : null}</span><b>{label(row.classification)}</b></div>)}</div></details>
    </> : null}
  </section>;
}
