"use client";

import { useMemo, useState } from "react";
import type { FinanceExportRecord } from "@/lib/club-finance-dashboard";

const PAGE_SIZE = 25;
const money = (minor: number) => `£${(minor / 100).toFixed(2)}`;
const label = (value: string) => {
  const labels: Record<string, string> = {
    franchise_membership_unclassified: "Franchise membership · review needed",
    franchise_unclassified: "Franchise payment · review needed",
    franchise_monthly_membership: "Monthly membership",
    franchise_annual_membership: "Annual membership",
    franchise_day_pass: "Day Pass",
    franchise_week_pass: "Week Pass",
    franchise_joining_fee: "Joining fee",
    other_products_services: "Products & Services",
    food_drink_consumables: "Food & drink",
    pt_transformation: "Personal training",
    glow_zone: "Glow Zone",
    unclassified: "Awaiting classification review",
  };
  return labels[value] ?? value.replaceAll("_", " ");
};

export function ClubFinanceActivityHistory({ rows }: { rows: FinanceExportRecord[] }) {
  const [query, setQuery] = useState("");
  const [source, setSource] = useState("");
  const [status, setStatus] = useState("");
  const [page, setPage] = useState(1);
  const sources = [...new Set(rows.map(row => row.source))].sort();
  const statuses = [...new Set(rows.map(row => row.status))].sort();
  const filtered = useMemo(() => rows.filter(row => (!source || row.source === source) && (!status || row.status === status)
    && (!query.trim() || `${row.reference} ${row.source} ${row.venue} ${row.category} ${row.status} ${row.receivingAccount ?? ""} ${row.reconciliation ?? ""}`.toLocaleLowerCase("en-GB").includes(query.trim().toLocaleLowerCase("en-GB"))))
    .sort((a,b) => b.date.localeCompare(a.date)), [rows, source, status, query]);
  const pageCount = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const currentPage = Math.min(page, pageCount);
  const visible = filtered.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);
  return <section className="club-finance-activity-history" aria-label="All financial transactions">
    <div className="club-finance-activity-filters">
      <label>Search<input type="search" value={query} onChange={event=>{setQuery(event.target.value);setPage(1);}} placeholder="Reference, category, account" /></label>
      <label>Source<select value={source} onChange={event=>{setSource(event.target.value);setPage(1);}}><option value="">All sources</option>{sources.map(value=><option key={value}>{value}</option>)}</select></label>
      <label>Status<select value={status} onChange={event=>{setStatus(event.target.value);setPage(1);}}><option value="">All statuses</option>{statuses.map(value=><option key={value}>{value}</option>)}</select></label>
    </div>
    <p className="muted">{filtered.length} records · provider duplicates remain marked as excluded from R12 totals.</p>
    <div className="club-finance-activity-table-wrap"><table><thead><tr><th>Date</th><th>Source / reference</th><th>Category</th><th>Venue</th><th>Status</th><th>Account</th><th>Gross</th><th>Refund</th><th>Net</th></tr></thead><tbody>{visible.map((row,index)=><tr key={`${row.source}:${row.reference}:${row.date}:${index}`}>
      <td>{row.date === "Date unavailable" ? row.date : new Date(row.date).toLocaleString("en-GB")}</td><td>{row.source}<small>{row.reference}</small></td><td>{label(row.category)}<small>{row.reconciliation ?? ""}</small></td><td>{label(row.venue)}</td><td>{label(row.status)}{row.providerStatus ? <small>{label(row.providerStatus)}</small> : null}</td><td>{label(row.receivingAccount ?? "Not recorded")}</td><td>{row.currency} {money(row.grossMinor)}</td><td>{row.refundMinor ? money(row.refundMinor) : "—"}</td><td>{row.currency} {money(row.grossMinor-(row.refundMinor??0))}</td>
    </tr>)}</tbody></table></div>
    {visible.length===0?<p className="muted">No transactions match these filters.</p>:null}
    {pageCount>1?<div className="club-finance-provider-pagination"><button type="button" className="secondary" disabled={currentPage<=1} onClick={()=>setPage(currentPage-1)}>Previous</button><span>Page {currentPage} of {pageCount}</span><button type="button" className="secondary" disabled={currentPage>=pageCount} onClick={()=>setPage(currentPage+1)}>Next</button></div>:null}
  </section>;
}
