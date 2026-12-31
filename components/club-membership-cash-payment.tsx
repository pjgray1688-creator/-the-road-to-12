"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { recordMembershipCashPaymentAction } from "@/app/club/shop/actions";

type BillingRow = {
  id: string;
  amount_minor: number;
  currency: string;
  state: string;
  next_due_at: string;
  provider_type?: string;
  payment_method_family?: string;
  frequency?: string;
  billing_anchor_day?: number;
  coverage_start_at?: string | null;
  coverage_end_at?: string | null;
};

const isoDate = (date: Date) => date.toISOString().slice(0, 10);
const localDate = () => {
  const date = new Date();
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
};
function periodFor(row: BillingRow) {
  const due = new Date(row.coverage_start_at ?? row.next_due_at);
  const start = isoDate(due);
  const boundary = row.coverage_end_at ? new Date(row.coverage_end_at) : new Date(due);
  if (!row.coverage_end_at) {
    const frequency = row.frequency ?? "monthly";
    if (frequency === "weekly") boundary.setUTCDate(boundary.getUTCDate() + 7);
    else {
      const months = frequency === "quarterly" ? 3 : frequency === "annual" ? 12 : 1;
      const anchor = row.billing_anchor_day ?? due.getUTCDate();
      boundary.setUTCDate(1);
      boundary.setUTCMonth(boundary.getUTCMonth() + months);
      const last = new Date(Date.UTC(boundary.getUTCFullYear(), boundary.getUTCMonth() + 1, 0)).getUTCDate();
      boundary.setUTCDate(Math.min(anchor, last));
    }
  }
  boundary.setUTCDate(boundary.getUTCDate() - 1);
  return { start, end: isoDate(boundary) };
}

export function ClubMembershipCashPayment({ organisationId, locations, rows }: { organisationId: string; locations: Array<{ id: string; name: string }>; rows: BillingRow[] }) {
  const cashObligations = rows.filter(row => (row.payment_method_family === "cash" || row.provider_type === "cash") && ["due", "overdue", "grace", "failed", "retry_scheduled"].includes(row.state)).sort((left, right) => Date.parse(left.next_due_at) - Date.parse(right.next_due_at));
  const [selectedObligationId, setSelectedObligationId] = useState(cashObligations[0]?.id ?? "");
  const due = cashObligations.find(row => row.id === selectedObligationId) ?? cashObligations[0];
  if (!due) return <p className="muted">No outstanding cash membership payment.</p>;
  return <div>
    {cashObligations.length > 1 ? <label>Outstanding cash payment<select value={due.id} onChange={event => setSelectedObligationId(event.target.value)}>{cashObligations.map(row => <option key={row.id} value={row.id}>{new Date(row.next_due_at).toLocaleDateString("en-GB")} · £{(row.amount_minor / 100).toFixed(2)} · {row.state.replaceAll("_", " ")}</option>)}</select></label> : null}
    <CashPaymentForm key={due.id} organisationId={organisationId} locations={locations} due={due} />
  </div>;
}

function CashPaymentForm({ organisationId, locations, due }: { organisationId: string; locations: Array<{ id: string; name: string }>; due: BillingRow }) {
  const period = due ? periodFor(due) : undefined;
  const [pending, startTransition] = useTransition();
  const [message, setMessage] = useState<string>();
  const [locationId, setLocationId] = useState(locations[0]?.id ?? "");
  const [receiptDate, setReceiptDate] = useState(localDate);
  const [billingPeriodStart, setBillingPeriodStart] = useState(period?.start ?? "");
  const [billingPeriodEnd, setBillingPeriodEnd] = useState(period?.end ?? "");
  const [paidThroughDate, setPaidThroughDate] = useState(period?.end ?? "");
  const [verificationNote, setVerificationNote] = useState("");
  const [amountText, setAmountText] = useState<string>();
  const [idempotencyKey, setIdempotencyKey] = useState(() => crypto.randomUUID());
  const router = useRouter();
  const record = () => {
    if (!locationId) { setMessage("A physical location is required."); return; }
    if (!receiptDate || !billingPeriodStart || !billingPeriodEnd || !paidThroughDate || verificationNote.trim().length < 3) { setMessage("Enter the date received, billing period, paid-through date and how the cash was verified."); return; }
    const amountMinor = amountText === undefined ? due.amount_minor : /^\d+(?:\.\d{1,2})?$/.test(amountText.trim()) ? Math.round(Number(amountText) * 100) : NaN;
    if (!Number.isInteger(amountMinor) || amountMinor <= 0) { setMessage("Enter a valid cash amount to the nearest penny."); return; }
    if (!window.confirm(`Record ${new Intl.NumberFormat("en-GB", { style: "currency", currency: due.currency }).format(amountMinor / 100)} cash received at ${locations.find(item => item.id === locationId)?.name ?? "the selected venue"} for the scheduled membership period? This settles only this obligation and does not start another collection.`)) return;
    startTransition(async () => {
      const result = await recordMembershipCashPaymentAction({ organisationId, obligationId: due.id, locationId, amountMinor, currency: due.currency, idempotencyKey, receiptDate, billingPeriodStart, billingPeriodEnd, paidThroughDate, verificationNote: verificationNote.trim() });
      setMessage(result.ok ? result.coverageNeedsReview ? "Cash receipt recorded for the stated billing period. This membership is expired or inactive; review membership coverage separately before confirming access." : "Verified cash payment recorded and the outstanding period settled." : result.error);
      if (result.ok) { setIdempotencyKey(crypto.randomUUID()); router.refresh(); }
    });
  };
  return <div>
    <p className="muted">Scheduled {new Date(due.next_due_at).toLocaleDateString("en-GB")} · £{(due.amount_minor / 100).toFixed(2)} · Cash. One payment settles this period for all linked holders; the renewal anniversary remains unchanged.</p>
    <label>Reception venue<select required value={locationId} onChange={event => setLocationId(event.target.value)}><option value="">Choose venue</option>{locations.map(location => <option key={location.id} value={location.id}>{location.name}</option>)}</select></label>
    <label>Amount received (£)<input type="number" min="0.01" step="0.01" inputMode="decimal" value={amountText ?? (due.amount_minor / 100).toFixed(2)} onChange={event => setAmountText(event.target.value)} /></label>
    <label>Date received<input type="date" value={receiptDate} onChange={event => setReceiptDate(event.target.value)} /></label>
    <label>Billing period starts<input type="date" value={billingPeriodStart} onChange={event => setBillingPeriodStart(event.target.value)} /></label>
    <label>Billing period ends<input type="date" value={billingPeriodEnd} onChange={event => setBillingPeriodEnd(event.target.value)} /></label>
    <label>Paid through<input type="date" value={paidThroughDate} onChange={event => setPaidThroughDate(event.target.value)} /></label>
    <label>Verification note<input value={verificationNote} onChange={event => setVerificationNote(event.target.value)} minLength={3} maxLength={500} placeholder="e.g. Counted at reception; receipt 1842" /></label>
    <button type="button" className="primary" onClick={record} disabled={pending || !locationId || !verificationNote.trim()}>{pending ? "Recording…" : "Record verified cash payment"}</button>
    {!locationId ? <p className="muted">Choose a physical location before recording cash.</p> : null}
    {message ? <p className="muted" role="status">{message}</p> : null}
  </div>;
}
