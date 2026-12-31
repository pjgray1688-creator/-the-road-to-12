"use client";

import Link from "next/link";
import { useState } from "react";
import { moneyMinor } from "@/lib/club-finance-dashboard";
import { filterPaymentAttentionRows, summarizePaymentAttention, type ClubPaymentAttentionRow } from "@/lib/club-payment-management";

const stateLabel: Record<string, string> = {
  due: "Due",
  payment_pending: "Processing",
  failed: "Failed",
  retry_scheduled: "Retry scheduled",
  grace: "Within grace",
  overdue: "Overdue",
};

function date(value?: string | null) {
  if (!value || !Number.isFinite(Date.parse(value))) return "Not recorded";
  return new Date(value).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "Europe/London" });
}

export function ClubPaymentAttention({ organisationId, locationId, rows, unavailable }: {
  organisationId: string;
  locationId?: string;
  rows: ClubPaymentAttentionRow[];
  unavailable: boolean;
}) {
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("all");
  if (unavailable) return <section className="club-payment-attention"><h2>Membership payments needing attention</h2><p role="alert">The payment status list is unavailable. No zero balance is inferred.</p></section>;

  const summary = summarizePaymentAttention(rows);
  const filteredRows = filterPaymentAttentionRows(rows, query, status);
  const profileQuery = new URLSearchParams({ org: organisationId });
  if (locationId) profileQuery.set("location", locationId);

  return <section className="club-payment-attention" aria-labelledby="club-payment-attention-title">
    <div className="club-payment-attention-heading">
      <div><h2 id="club-payment-attention-title">Membership payments needing attention</h2><p>Processing collections are separated from failed and overdue payments. No payment is recorded as received here.</p></div>
      <strong>{summary.total} open · {moneyMinor(summary.amountMinor)} due / failed</strong>
    </div>
    <div className="club-payment-attention-summary" aria-label="Payment status counts">
      <span>Failed <strong>{summary.failed}</strong></span>
      <span>Retrying <strong>{summary.retrying}</strong></span>
      <span>Processing <strong>{summary.processing}</strong></span>
      <span>Within grace <strong>{summary.grace}</strong></span>
      <span>Due / overdue <strong>{summary.overdue}</strong></span>
      <span>Access suspended <strong>{summary.suspended}</strong></span>
    </div>
    {summary.processing ? <p className="club-payment-processing-note">{summary.processing} provider collection{summary.processing === 1 ? " is" : "s are"} processing ({moneyMinor(summary.processingAmountMinor)}); wait for provider outcome before taking another payment.</p> : null}
    <div className="club-payment-attention-filters"><label>Find a member<input type="search" value={query} onChange={event => setQuery(event.currentTarget.value)} placeholder="Name, membership or venue" /></label><label>Payment status<select value={status} onChange={event => setStatus(event.currentTarget.value)}><option value="all">All open payments</option><option value="payment_pending">Processing</option><option value="retry_scheduled">Retry scheduled</option><option value="failed">Failed</option><option value="grace">Within grace</option><option value="due_or_overdue">Due / overdue</option><option value="suspended">Access suspended</option></select></label><span role="status">Showing {filteredRows.length} of {rows.length}</span></div>
    {filteredRows.length ? <div className="club-payment-attention-table-wrap"><table className="club-payment-attention-table">
      <thead><tr><th>Member</th><th>Membership</th><th>Payment</th><th>Original due</th><th>Grace ends</th><th>Access</th><th><span className="sr-only">Actions</span></th></tr></thead>
      <tbody>{filteredRows.map((row, index) => <tr key={row.obligation_id ?? `${row.membership_id}:${row.customer_id ?? index}`}>
        <td><strong>{row.display_name || "Member record"}</strong><small>{row.venue_name || "Venue not recorded"}</small></td>
        <td>{row.membership_type || "Membership"}</td>
        <td><strong>{moneyMinor(row.amount_minor)}</strong><small>{stateLabel[row.state] ?? row.state.replaceAll("_", " ")}</small></td>
        <td>{date(row.next_due_at)}</td>
        <td>{row.grace_expires_at ? date(row.grace_expires_at) : "Not applicable"}<small>{row.grace_category?.replaceAll("_", " ") ?? ""}</small></td>
        <td>{row.access_suspended ? <span className="club-payment-status club-payment-status--blocked">Suspended</span> : <span className="club-payment-status">Allowed</span>}</td>
        <td>{row.customer_id ? <Link className="secondary" href={`/club/members/customer/${encodeURIComponent(row.customer_id)}?${profileQuery.toString()}`}>Open member</Link> : <span>Member link needed</span>}</td>
      </tr>)}</tbody>
    </table></div> : <p className="club-payment-attention-empty">{rows.length ? "No payment records match these filters." : "No open membership payment records in this view."}</p>}
  </section>;
}
