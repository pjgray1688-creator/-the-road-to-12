"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { clubPaymentSetupQueueStatus, filterClubPaymentSetupQueue, type ClubPaymentSetupQueueFilter, type ClubPaymentSetupQueueRow } from "@/lib/club-payment-setup-queue";
import styles from "@/app/club/payments/setup/page.module.css";

const date = (value?: string | null) => value ? new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", dateStyle: "medium" }).format(new Date(value)) : "Not scheduled";
const money = (amount: unknown, currency: string) => Number.isSafeInteger(amount)
  ? new Intl.NumberFormat("en-GB", { style: "currency", currency: currency || "GBP" }).format(Number(amount) / 100)
  : "Amount not recorded";
const methodLabel = (method?: string | null) => ({ cash: "Cash", in_gym_card: "In-gym card", bank_transfer: "Bank transfer", stripe: "Stripe", gocardless: "GoCardless" } as Record<string, string>)[method ?? ""] ?? "Unconfirmed";
const statusLabel = (row: ClubPaymentSetupQueueRow) => {
  const status = clubPaymentSetupQueueStatus(row);
  if (status === "active") return "Active collection";
  if (status === "no_arrangement") return "No recurring arrangement";
  if (status === "setup_in_progress") return `Setup ${row.latest_setup_state?.replaceAll("_", " ")}`;
  if (row.provider_authority_state && !["active", "pending"].includes(row.provider_authority_state)) return `Mandate ${row.provider_authority_state.replaceAll("_", " ")}`;
  return "Review arrangement";
};

const filters: Array<[ClubPaymentSetupQueueFilter, string]> = [
  ["all", "All"], ["no_arrangement", "No arrangement"], ["setup_in_progress", "Setup in progress"],
  ["review", "Needs review"], ["active", "Active collection"], ["manual", "Manual payment"],
];

export function ClubPaymentSetupQueue({ organisationId, rows }: { organisationId: string; rows: ClubPaymentSetupQueueRow[] }) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<ClubPaymentSetupQueueFilter>("all");
  const visible = useMemo(() => filterClubPaymentSetupQueue(rows, query, filter), [rows, query, filter]);
  return <>
    <div className={styles.filters}>
      <label><span>Find member or membership</span><input type="search" value={query} onChange={event => setQuery(event.target.value)} placeholder="Name, email, membership or venue" /></label>
      <label><span>Arrangement status</span><select value={filter} onChange={event => setFilter(event.target.value as ClubPaymentSetupQueueFilter)}>{filters.map(([value, label]) => <option value={value} key={value}>{label}</option>)}</select></label>
    </div>
    <p className={styles.count} aria-live="polite">{visible.length} of {rows.length} recurring memberships</p>
    {visible.length ? <>
      <div className={styles.tableWrap}>
        <table className={styles.table}><thead><tr><th>Member / payer</th><th>Membership</th><th>Expected method</th><th>Arrangement</th><th>Next collection</th><th>Saved card</th><th>Manage</th></tr></thead>
          <tbody>{visible.map((row, index) => {
            const customerId = row.customer_id ?? "";
            const arrangementStatus = statusLabel(row);
            const method = methodLabel(row.expected_method ?? row.provider_type);
            return <tr key={`${row.membership_id ?? "membership"}-${customerId || index}`}>
              <td><strong>{row.member_name || "Payer needs review"}</strong>{row.email ? <small>{row.email}</small> : null}{row.venue ? <small>{row.venue}</small> : null}</td>
              <td>{row.membership_name || "Recurring membership"}{Number(row.covered_people) > 1 ? <small>{row.covered_people} individual holders · one payer</small> : null}</td>
              <td>{method}</td><td>{arrangementStatus}{row.provider_type ? <small>{row.provider_type} · {row.collection_control?.replaceAll("_", " ") || "collection owner unavailable"} · {row.collection_status?.replaceAll("_", " ") || "collection status unavailable"}</small> : null}</td>
              <td>{date(row.next_due_at)}{row.amount_minor != null ? <small>{money(row.amount_minor, row.currency ?? "GBP")}</small> : null}</td>
              <td>{row.card_brand && row.card_last4 ? `${row.card_brand} ···· ${row.card_last4}${row.card_exp_month ? ` · ${String(row.card_exp_month).padStart(2, "0")}/${String(row.card_exp_year).slice(-2)}` : ""}` : "Not confirmed"}</td>
              <td>{customerId ? <Link className="secondary" href={`/club/members/customer/${encodeURIComponent(customerId)}?org=${encodeURIComponent(organisationId)}`}>Open member</Link> : <span>Payer needs review</span>}</td>
            </tr>;
          })}</tbody>
        </table>
      </div>
      <div className={styles.mobileCards}>
        {visible.map((row, index) => <article key={`${row.membership_id ?? "membership"}-${row.customer_id ?? index}`}>
          <div><strong>{row.member_name || "Payer needs review"}</strong><span className={styles.status}>{statusLabel(row)}</span></div>
          <p>{row.membership_name || "Recurring membership"}{Number(row.covered_people) > 1 ? ` · ${row.covered_people} holders, one payer` : ""}</p>
          <dl><div><dt>Payment</dt><dd>{methodLabel(row.expected_method ?? row.provider_type)}</dd></div><div><dt>Next collection</dt><dd>{date(row.next_due_at)}{row.amount_minor != null ? ` · ${money(row.amount_minor, row.currency ?? "GBP")}` : ""}</dd></div><div><dt>Venue</dt><dd>{row.venue || "Not recorded"}</dd></div><div><dt>Card</dt><dd>{row.card_brand && row.card_last4 ? `${row.card_brand} ···· ${row.card_last4}` : "Not confirmed"}</dd></div></dl>
          {row.customer_id ? <Link className="secondary" href={`/club/members/customer/${encodeURIComponent(row.customer_id)}?org=${encodeURIComponent(organisationId)}`}>Open member</Link> : null}
        </article>)}
      </div>
    </> : <p className={styles.empty}>{rows.length ? "No payment arrangements match these filters." : "No recurring memberships are available in this view."}</p>}
  </>;
}
