"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import type { ClubProduct, OrganisationLocation } from "@/lib/club";
import { recordExistingMembershipCashPaymentAction, updateClubMembershipAction } from "@/app/club/members/actions";
import { formatClubDate, membershipPaidThroughDateInput } from "@/lib/club-date-display";
import { ClubExistingMemberStripePayments, type ExistingMemberStripeFlow } from "@/components/club-existing-member-stripe-payments";
import styles from "./club-member-management.module.css";

type Payment = { id: string; kind: string; method?: string; state?: string; amount_minor: number; currency: string; payment_received_at?: string; external_reference?: string; paid_through_date?: string; evidence_note?: string };
export type MembershipManagementDetail = {
  id: string; product_id: string; product_name: string; product_kind: string; billing: string; is_lifetime: boolean;
  status: "active" | "paused" | "expired" | "cancelled"; starts_at: string; ends_at?: string | null; source: string;
  billing_arrangement?: { provider_type?: string; payment_method_family?: string; state?: string; provider_subscription_reference?: string | null; provider_payment_method_reference?: string | null; next_due_at?: string; frequency?: string; amount_minor?: number; currency?: string; stripe_merchant_entity?: string | null; stripe_account_id?: string | null; provider_authority_state?: string; collection_status?: string; collection_control?: string } | null;
  payments: Payment[]; shared_contract: boolean; has_billing_obligation: boolean;
};

const today = () => new Date().toISOString().slice(0, 10);
const money = (amount: number, currency: string) => new Intl.NumberFormat("en-GB", { style: "currency", currency: currency || "GBP" }).format(amount / 100);

export function ClubMembershipManager({ organisationId, customerId, detail, products, locations, canManage, canRecordCash, obligations, canTakePayment, canManageStripePayments = canManage, stripeSetupFlows = [], allowSyntheticHandover = false }: { organisationId: string; customerId: string; detail: MembershipManagementDetail; products: ClubProduct[]; locations: OrganisationLocation[]; canManage: boolean; canRecordCash: boolean; obligations: Array<{ id: string; membership_id?: string; amount_minor: number; currency: string; state: string; next_due_at: string }>; canTakePayment: boolean; canManageStripePayments?: boolean; stripeSetupFlows?: ExistingMemberStripeFlow[]; allowSyntheticHandover?: boolean }) {
  const [editing, setEditing] = useState(false); const [cashOpen, setCashOpen] = useState(false); const [paidThroughPreview, setPaidThroughPreview] = useState("");
  const [pending, startTransition] = useTransition(); const [message, setMessage] = useState(""); const router = useRouter();
  const [paymentKey, setPaymentKey] = useState(() => crypto.randomUUID());
  const providerManaged = Boolean(detail.billing_arrangement);
  const productOptions = products.filter(product => product.kind === "membership"
    && (product.id === detail.product_id || (!product.archivedAt && !product.legacyImportCategory)));
  function update(form: FormData) {
    if (!window.confirm("Save this membership change? Provider billing, payments and household payer details will not be changed.")) return;
    startTransition(async () => {
      setMessage("");
      const result = await updateClubMembershipAction({ organisationId, customerId, membershipId: detail.id,
        productId: String(form.get("productId") ?? detail.product_id), status: String(form.get("status") ?? "expired") as "active" | "paused" | "expired",
        startsOn: String(form.get("startsOn") ?? ""), endsOn: String(form.get("endsOn") ?? ""), reason: String(form.get("reason") ?? "") });
      if (!result.ok) { setMessage(result.error); return; }
      setMessage("Membership details saved and audited."); setEditing(false); router.refresh();
    });
  }
  function recordCash(form: FormData) {
    const amount = String(form.get("amount") ?? "").trim();
    const amountMinor = /^\d+(?:\.\d{1,2})?$/.test(amount) ? Math.round(Number(amount) * 100) : NaN;
    if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0) { setMessage("Enter a valid amount in pounds."); return; }
    if (!window.confirm(`Record ${money(amountMinor, "GBP")} cash received and extend access through ${String(form.get("paidThrough") ?? "the selected date")}?`)) return;
    startTransition(async () => {
      setMessage("");
      const result = await recordExistingMembershipCashPaymentAction({ organisationId, customerId, membershipId: detail.id,
        locationId: String(form.get("locationId") ?? ""), amountMinor,
        receiptDate: String(form.get("receiptDate") ?? ""), periodStart: String(form.get("periodStart") ?? ""),
        periodEnd: String(form.get("periodEnd") ?? ""), paidThrough: String(form.get("paidThrough") ?? ""),
        note: String(form.get("note") ?? ""), idempotencyKey: paymentKey });
      if (!result.ok) { setMessage(result.error); return; }
      setMessage(`Cash recorded. Membership is paid through ${formatClubDate(result.paidThrough)}.`);
      setPaymentKey(crypto.randomUUID()); setCashOpen(false); router.refresh();
    });
  }
  const providerLabel = detail.billing_arrangement ? `${detail.billing_arrangement.provider_type ?? "Payment provider"} · ${detail.billing_arrangement.payment_method_family ?? "method not recorded"} · ${detail.billing_arrangement.state ?? "status unavailable"}` : undefined;
  return <section className={styles.manager}>
    <div className={styles.membershipTools}>
      <div>{providerLabel ? <span>{providerLabel}{detail.billing_arrangement?.provider_subscription_reference ? ` · Ref ${detail.billing_arrangement.provider_subscription_reference}` : ""}</span> : null}{detail.shared_contract ? <span>Managed through household agreement</span> : null}{providerManaged ? <span>Paid-through status follows verified provider records</span> : null}</div>
      {canManage && !providerManaged && detail.status !== "cancelled" && !detail.shared_contract ? <button className="secondary" type="button" onClick={() => { setEditing(value => !value); setMessage(""); }}>{editing ? "Close editor" : "Edit membership"}</button> : providerManaged ? <span className={styles.readOnly}>Provider managed</span> : detail.shared_contract ? <span className={styles.readOnly}>Household managed</span> : null}
    </div>
    {editing ? <form action={update} className={styles.manager}>
      <label>Membership product<select name="productId" defaultValue={detail.product_id}>{productOptions.map(product => <option key={product.id} value={product.id}>{product.name}{product.isLifetime ? " · Lifetime" : product.fixedTermValue ? ` · ${product.fixedTermValue} ${product.fixedTermUnit} fixed term` : ` · ${product.billing}`}{product.archivedAt || product.legacyImportCategory ? " · existing record" : ""}</option>)}</select></label>
      <label>Status<select name="status" defaultValue={detail.status === "cancelled" ? "expired" : detail.status} disabled={detail.status === "cancelled"}><option value="active">Active</option><option value="paused">Paused</option><option value="expired">Lapsed</option></select></label>
      <label>Start date<input name="startsOn" type="date" required defaultValue={detail.starts_at.slice(0, 10)} /></label>
      <label>Paid through / expiry date<input name="endsOn" type="date" defaultValue={detail.is_lifetime ? "" : membershipPaidThroughDateInput(detail.ends_at)} disabled={detail.is_lifetime} /></label>
      {detail.is_lifetime ? <p className="muted">This verified lifetime product has no expiry date.</p> : null}
      {detail.shared_contract ? <p className="muted">Shared payer terms are shown separately; changes to this membership are blocked until managed through its household contract.</p> : null}
      <label>Reason for change<textarea name="reason" required minLength={8} maxLength={500} /></label>
      <div className={styles.actions}><button className="primary" disabled={pending || detail.shared_contract} type="submit">{pending ? "Saving…" : "Save membership"}</button><button className="secondary" type="button" disabled={pending} onClick={() => setEditing(false)}>Cancel</button></div>
    </form> : null}
    {canRecordCash && detail.status === "active" && !detail.is_lifetime && !providerManaged && !detail.shared_contract && !detail.has_billing_obligation ? <div className="club-cash-member-payment">
      {!cashOpen ? <button className="secondary" type="button" onClick={() => { setCashOpen(true); setPaidThroughPreview(""); setMessage(""); }}>Record cash payment</button> : <form action={recordCash} className={styles.cashForm}>
        <p className="muted">Record money physically received. This records the payment and paid-through date; it does not create a subscription or provider payment.</p>
        <label>Venue<select name="locationId" required defaultValue=""><option value="" disabled>Choose venue</option>{locations.filter(location => location.active).map(location => <option key={location.id} value={location.id}>{location.name}</option>)}</select></label>
        <label>Amount received (£)<input name="amount" inputMode="decimal" type="number" min="0.01" step="0.01" required /></label>
        <label>Date paid<input name="receiptDate" type="date" max={today()} defaultValue={today()} required /></label>
        <label>Membership period starts<input name="periodStart" type="date" required /></label>
        <label>Membership period ends<input name="periodEnd" type="date" required onChange={event => setPaidThroughPreview(event.currentTarget.value)} /></label>
        <label>Paid through<input name="paidThrough" type="date" value={paidThroughPreview} readOnly required /></label>
        <p className="muted">Preview: access runs through {paidThroughPreview ? formatClubDate(paidThroughPreview) : "the selected period end"}; the stored expiry boundary is the following midnight in Europe/London.</p>
        <label>Receipt / note<textarea name="note" minLength={8} maxLength={500} required placeholder="For example: cash counted at reception; receipt reference" /></label>
        <div className={styles.actions}><button className="primary" type="submit" disabled={pending}>{pending ? "Recording…" : "Confirm cash received"}</button><button className="secondary" type="button" disabled={pending} onClick={() => setCashOpen(false)}>Cancel</button></div>
      </form>}
    </div> : null}
    {detail.has_billing_obligation ? <p className="muted">This membership has a billing schedule. Record cash against its outstanding obligation so the schedule reconciles correctly.</p> : null}
    <ClubExistingMemberStripePayments organisationId={organisationId} customerId={customerId} membershipId={detail.id} activeMembership={detail.status === "active"} lifetime={detail.is_lifetime} obligations={obligations} canManage={canManageStripePayments && !detail.shared_contract} canTakePayment={canTakePayment} arrangement={detail.billing_arrangement} setupFlows={stripeSetupFlows} allowSyntheticHandover={allowSyntheticHandover} />
    {detail.shared_contract ? <p className="muted">Payments are managed through the verified shared payer agreement.</p> : null}
    {detail.payments.length ? <details className={styles.paymentHistory}><summary>Payment history <span>{detail.payments.length}</span></summary><div>{detail.payments.map(payment => <div className="club-detail-row" key={`${payment.kind}:${payment.id}`}><span>{payment.method ?? payment.kind} · {payment.state ?? "recorded"}<small>{payment.payment_received_at ? new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", dateStyle: "medium", timeStyle: "short" }).format(new Date(payment.payment_received_at)) : "Date not recorded"}{payment.paid_through_date ? ` · Paid through ${formatClubDate(payment.paid_through_date)}` : ""}{payment.external_reference ? ` · Ref ${payment.external_reference}` : ""}{payment.evidence_note ? ` · ${payment.evidence_note}` : ""}</small></span><strong>{money(payment.amount_minor, payment.currency)}</strong></div>)}</div></details> : null}
    {message ? <p role="status" className="muted">{message}</p> : null}
  </section>;
}
