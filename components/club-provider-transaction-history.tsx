"use client";

import { useMemo, useState } from "react";
import { filterProviderFinanceTransactions, goCardlessFinanceDateBasis, goCardlessFinancePeriodDate, historicalStripeClassification, providerFinancePage, type ProviderFinanceTransaction } from "@/lib/club-provider-finance";
import { ClubProviderClassificationControl } from "@/components/club-provider-classification-control";

const classificationLabels: Record<string, string> = {
  franchise_membership: "Franchise membership", franchise_monthly_membership: "Monthly membership",
  franchise_annual_membership: "Annual membership", franchise_day_pass: "Day Pass", franchise_week_pass: "Week Pass",
  franchise_membership_unclassified: "Possible membership · review needed", franchise_unclassified: "Franchise payment · review needed",
  products_services: "Products & Services", glow_zone: "Glow Zone", unclassified: "Awaiting review",
  commerce_unmatched: "Shop order link · payment match needed",
};

const statusLabels: Record<string, string> = {
  paid_out: "Paid out by provider", confirmed: "Confirmed, awaiting settlement", pending_submission: "Scheduled payment",
  submitted: "Payment processing", failed: "Failed payment attempt", cancelled: "Cancelled payment",
  charged_back: "Payment reversal", refunded: "Refunded", partially_refunded: "Partially refunded",
};

export function ClubProviderTransactionHistory({ transactions, provider = "gocardless", organisationId, canReviewClassifications = false }: { transactions: ProviderFinanceTransaction[]; provider?: "gocardless" | "stripe"; organisationId?: string; canReviewClassifications?: boolean }) {
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("");
  const [account, setAccount] = useState("");
  const [page, setPage] = useState(1);
  const filtered = useMemo(() => filterProviderFinanceTransactions(transactions, search, status, account), [transactions, search, status, account]);
  const result = useMemo(() => providerFinancePage(filtered, page), [filtered, page]);
  const statuses = [...new Set(transactions.map(row => row.provider_status))].sort();
  const accounts = provider === "stripe"
    ? [{ key: "madhouse_franchise", label: "Madhouse Franchise" }, { key: "madhouse_products_services", label: "Madhouse Products & Services" }]
    : [{ key: "carlton", label: "Carlton" }, { key: "rotherham", label: "Rotherham" }];
  const accountLabel = (key: string) => accounts.find(row => row.key === key)?.label ?? "Unrecognised account";
  return <section aria-label={`Imported ${provider === "stripe" ? "Stripe" : "GoCardless"} payment history`}>
    <div className="club-finance-provider-filters">
      <label>Search member or reference<input value={search} onChange={event => { setSearch(event.target.value); setPage(1); }} /></label>
      <label>Payment status<select value={status} onChange={event => { setStatus(event.target.value); setPage(1); }}><option value="">All statuses</option>{statuses.map(value => <option key={value} value={value}>{statusLabels[value] ?? value.replaceAll("_", " ")}</option>)}</select></label>
      <label>Receiving account<select value={account} onChange={event => { setAccount(event.target.value); setPage(1); }}><option value="">Both accounts</option>{accounts.map(row=><option key={row.key} value={row.key}>{row.label}</option>)}</select></label>
    </div>
    <p className="muted">Showing {filtered.length ? (result.page - 1) * 25 + 1 : 0}–{Math.min(result.page * 25, filtered.length)} of {filtered.length}. Provider-paid status is not verified bank settlement.</p>
    <div className="club-list">{result.rows.map(row => <article className="club-detail-row" key={row.id}>
      <span><strong>{row.member_name ?? "Unmatched provider payment"} · {statusLabels[row.provider_status] ?? row.provider_status.replaceAll("_", " ")}</strong>
        <small>{accountLabel(row.provider_account_key)} · {row.reconciliation_state === "matched" ? "Linked to member" : "Unmatched"}</small>
        {provider === "gocardless" ? <><small>Charge date {row.charge_date ?? "not recorded"} · imported {row.provider_created_at ? new Date(row.provider_created_at).toLocaleDateString("en-GB") : "date unavailable"}</small><small>Reporting date {goCardlessFinancePeriodDate(row) ?? "unavailable"} · {goCardlessFinanceDateBasis(row)}. A scheduled charge date is a historical reporting basis, not a payout or bank-settlement date.</small></> : <><small>Provider event created {row.provider_created_at ? new Date(row.provider_created_at).toLocaleDateString("en-GB") : "date unavailable"} · {classificationLabels[historicalStripeClassification(row)] ?? "Awaiting review"}</small><small>Provider payout status {row.settlement_status?.replaceAll("_", " ") ?? "not recorded"}{row.settlement_created_at ? ` · ${new Date(row.settlement_created_at).toLocaleDateString("en-GB")}` : ""}{row.payout_reference ? ` · payout ${row.payout_reference}` : ""}. Bank settlement is not independently verified.</small></>}
        {row.r12_duplicate ? <small>Already represented in R12; excluded from provider-only income totals.</small> : null}
        {row.provider_status_updated_at ? <small>{row.provider_status === "paid_out" ? "Provider paid-out status updated" : "Provider status updated"} {new Date(row.provider_status_updated_at).toLocaleDateString("en-GB")} · bank receipt not verified</small> : null}
        {provider === "stripe" && row.classification_override ? <small>Reviewed category: {classificationLabels[row.classification_override.category] ?? "Reviewed payment purpose"} · {row.classification_override.reason} · reviewed {new Date(row.classification_override.updated_at).toLocaleDateString("en-GB")}</small> : null}
        <small>{row.provider_transaction_reference}</small></span>
      <strong>{row.currency} {(Number(row.amount_minor) / 100).toFixed(2)}</strong>
      {provider === "stripe" && organisationId && canReviewClassifications && row.provider_status === "succeeded" && row.event_kind === "payment" && !row.r12_duplicate
        ? <ClubProviderClassificationControl organisationId={organisationId} transactionId={row.id} currentCategory={row.classification_override?.category} currentReason={row.classification_override?.reason}/>
        : null}
    </article>)}</div>
    {!filtered.length ? <p className="muted">No provider payments match these filters.</p> : null}
    <nav className="club-finance-provider-pagination" aria-label="Provider payment pages"><button type="button" className="secondary" disabled={result.page <= 1} onClick={() => setPage(current => current - 1)}>Previous</button><span>Page {result.page} of {result.pageCount}</span><button type="button" className="secondary" disabled={result.page >= result.pageCount} onClick={() => setPage(current => current + 1)}>Next</button></nav>
  </section>;
}
