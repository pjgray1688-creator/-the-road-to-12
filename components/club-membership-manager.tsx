"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import type { ClubProduct, OrganisationLocation } from "@/lib/club";
import { confirmMadhouseCashPayerAction, convertSharedMembershipToIndividualAction, endMembershipAction, recordManualMembershipPaymentAllocationAction, updateClubMembershipAction } from "@/app/club/members/actions";
import { cancelGoCardlessMembershipArrangementAction, reverseStripeMembershipCancellationAction, scheduleStripeMembershipCancellationAction } from "@/app/club/members/stripe-payments/actions";
import { clubDateInput, formatClubDate, membershipEndBoundaryFromPaidThroughDate, membershipPaidThroughDate, membershipPaidThroughDateInput, todayClubDateInput } from "@/lib/club-date-display";
import { ClubExistingMemberStripePayments, type ExistingMemberStripeFlow } from "@/components/club-existing-member-stripe-payments";
import { ClubMembershipHousehold, HouseholdPersonPicker, type HouseholdHolder, type HouseholdPerson } from "@/components/club-membership-household";
import { changeSharedMembershipProductAction, convertMembershipToSharedAction } from "@/app/club/members/actions";
import { ClubFamilyContractTerms } from "@/components/club-family-contract-terms";
import { membershipSupportsAdditionalPerson } from "@/lib/madhouse-catalogue";
import styles from "./club-member-management.module.css";

type Payment = { id: string; kind: string; method?: string; state?: string; amount_minor: number; currency: string; payment_received_at?: string; external_reference?: string; billing_period_start?: string; billing_period_end?: string; paid_through_date?: string; receipt_id?: string; receipt_amount_minor?: number; receipt_allocated_minor?: number; receipt_remaining_minor?: number; evidence_note?: string };
type ProviderPayment = { id: string; provider: "stripe" | "gocardless"; membership_id?: string | null; amount_minor: number; currency: string; status: string; date?: string | null; reference?: string; coverage_start?: string | null; coverage_end?: string | null; merchant?: string };
export type AvailableMembershipReceipt = { id: string; method: "cash" | "bank_transfer" | "external_card"; amount_minor: number; currency: string; payment_received_at: string; external_reference?: string | null; evidence_note: string; allocated_minor: number; remaining_minor: number; location_id: string };
export type MembershipManagementDetail = {
  id: string; product_id: string; product_name: string; product_kind: string; billing: string; is_lifetime: boolean;
  status: "active" | "paused" | "expired" | "cancelled"; starts_at: string; ends_at?: string | null; source: string;
  billing_arrangement?: { provider_type?: string; payment_method_family?: string; state?: string; provider_subscription_reference?: string | null; provider_payment_method_reference?: string | null; next_due_at?: string; coverage_paid_through_at?: string | null; frequency?: string; amount_minor?: number; currency?: string; stripe_merchant_entity?: string | null; stripe_account_id?: string | null; provider_authority_state?: string; collection_status?: string; collection_control?: string; last_successful_payment_at?: string | null; customer_id?: string | null } | null;
  payments: Payment[]; shared_contract: boolean; shared_contract_terms?: { responsible_payer_customer_id?: string; responsible_payer_name?: string; amount_minor?: number; currency?: string; frequency?: string; billing_state?: string; paid_through_date?: string } | null; has_billing_obligation: boolean;
};
export type FamilyContractTerms = { amountMinor?: number; frequency?: string; state?: string; paidThroughDate?: string };

const today = () => todayClubDateInput();
const nextDate = (value: string) => { if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return ""; const [year, month, day] = value.split("-").map(Number); return new Date(Date.UTC(year, month - 1, day + 1)).toISOString().slice(0, 10); };
const monthlyPeriodEnd = (value: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return "";
  const [year, month, day] = value.split("-").map(Number);
  const nextMonthDays = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const nextDue = new Date(Date.UTC(year, month, Math.min(day, nextMonthDays)));
  nextDue.setUTCDate(nextDue.getUTCDate() - 1);
  return nextDue.toISOString().slice(0, 10);
};
const money = (amount: number, currency: string) => new Intl.NumberFormat("en-GB", { style: "currency", currency: currency || "GBP" }).format(amount / 100);
const providerPaymentSucceeded = (status: string) => /^(paid|paid_out|succeeded)$/i.test(status.trim()) || /[· ](paid|paid_out|succeeded)$/i.test(status.trim());

export function ClubMembershipManager({ organisationId, customerId, detail, products, locations, canManage, canManageHousehold = false, canManageFamilyPricing = false, familyTerms, household = [], canRecordCash, obligations, canTakePayment, canManageStripePayments = canManage, stripeSetupFlows = [], allowSyntheticHandover = false, providerPayments = [], availableReceipts = [], stripeCancellationScheduled = false }: { organisationId: string; customerId: string; detail: MembershipManagementDetail; products: ClubProduct[]; locations: OrganisationLocation[]; canManage: boolean; canManageHousehold?: boolean; canManageFamilyPricing?: boolean; familyTerms?: FamilyContractTerms; household?: HouseholdHolder[]; canRecordCash: boolean; obligations: Array<{ id: string; membership_id?: string; amount_minor: number; currency: string; state: string; next_due_at: string }>; canTakePayment: boolean; canManageStripePayments?: boolean; stripeSetupFlows?: ExistingMemberStripeFlow[]; allowSyntheticHandover?: boolean; providerPayments?: ProviderPayment[]; availableReceipts?: AvailableMembershipReceipt[]; stripeCancellationScheduled?: boolean }) {
  const [editing, setEditing] = useState(false); const [paymentOpen, setPaymentOpen] = useState(false); const [cancelOpen, setCancelOpen] = useState(false);
  const [paymentMethod, setPaymentMethod] = useState<"cash" | "bank_transfer" | "external_card">("bank_transfer");
  const [receiptMode, setReceiptMode] = useState<"new" | "existing">("new");
  const [selectedReceiptId, setSelectedReceiptId] = useState("");
  const [paymentPeriodStart, setPaymentPeriodStart] = useState(() => { const paidThrough = membershipPaidThroughDateInput(detail.ends_at); return paidThrough ? nextDate(paidThrough) : clubDateInput(detail.starts_at); });
  const [paymentPeriodEnd, setPaymentPeriodEnd] = useState(() => { const paidThrough = membershipPaidThroughDateInput(detail.ends_at); return monthlyPeriodEnd(paidThrough ? nextDate(paidThrough) : clubDateInput(detail.starts_at)); });
  const [paymentKey, setPaymentKey] = useState(() => crypto.randomUUID());
  const [editDraft, setEditDraft] = useState({ productId: detail.product_id, status: detail.status === "cancelled" ? "expired" as const : detail.status, startsOn: clubDateInput(detail.starts_at), endsOn: detail.is_lifetime ? "" : membershipPaidThroughDateInput(detail.ends_at), reason: "" });
  const [cancelDate, setCancelDate] = useState(today()); const [cancelReason, setCancelReason] = useState("");
  const [pending, startTransition] = useTransition(); const [message, setMessage] = useState(""); const router = useRouter();
  const [cashReason, setCashReason] = useState("");
  const [conversionPerson, setConversionPerson] = useState<HouseholdPerson>();
  const [conversionRole, setConversionRole] = useState<"adult" | "child" | "other">("other");
  const [sharedAmount, setSharedAmount] = useState(""); const [sharedFrequency, setSharedFrequency] = useState<"weekly" | "monthly" | "quarterly" | "annual" | "other">("monthly");
  const recordedRefs = new Set(detail.payments.map(payment => payment.external_reference).filter((value): value is string => Boolean(value)));
  const distinctProviderPayments = providerPayments.filter(payment => !payment.reference || !recordedRefs.has(payment.reference));
  const latestLinkedProviderPayment = providerPayments.filter(payment => providerPaymentSucceeded(payment.status)).sort((left, right) => Date.parse(right.date ?? "") - Date.parse(left.date ?? ""))[0];
  const paidThroughBoundary = detail.billing_arrangement?.coverage_paid_through_at || detail.ends_at;
  const providerManaged = Boolean(detail.billing_arrangement);
  const productOptions = products.filter(product => product.kind === "membership"
    && (product.id === detail.product_id || (!product.archivedAt && !product.legacyImportCategory)));
  const editingProduct = productOptions.find(product => product.id === editDraft.productId);
  const configuredProduct = products.find(product => product.id === detail.product_id);
  const currentPayerCustomerId = detail.shared_contract_terms?.responsible_payer_customer_id ?? household.find(holder => holder.billingContact)?.customerId ?? customerId;
  const currentPayerName = detail.shared_contract_terms?.responsible_payer_name ?? household.find(holder => holder.billingContact)?.displayName ?? "payer not recorded";
  function update(form: FormData) {
    const selectedProduct = productOptions.find(product => product.id === String(form.get("productId") ?? detail.product_id));
    const isSharedProduct = Boolean(selectedProduct && membershipSupportsAdditionalPerson(selectedProduct.name));
    if (detail.shared_contract && selectedProduct && !isSharedProduct && selectedProduct.id !== detail.product_id) {
      const reason = String(form.get("reason") ?? "").trim();
      if (reason.length < 8) { setMessage("Add a clear reason for the contract change."); return; }
      if (!window.confirm(`Change this to ${selectedProduct.name}? Only the responsible payer may remain covered. Paid-through access and the existing collection arrangement will be preserved; no collection will be started or changed.`)) return;
      startTransition(async () => {
        setMessage("");
        const result = await convertSharedMembershipToIndividualAction({ organisationId, membershipId: detail.id, productId: selectedProduct.id, reason });
        if (!result.ok) { setMessage(result.error); return; }
        setMessage("Membership changed to an individual contract. Paid-through access and collection arrangements were preserved."); setEditing(false); router.refresh();
      });
      return;
    }
    if (isSharedProduct && detail.shared_contract && selectedProduct?.id !== detail.product_id) {
      if (!selectedProduct) { setMessage("Choose a current shared membership product."); return; }
      const amountMinor = /^\d+(?:\.\d{1,2})?$/.test(sharedAmount.trim()) ? Math.round(Number(sharedAmount) * 100) : NaN;
      if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0) { setMessage("Enter the agreed household amount before changing the contract type."); return; }
      if (!window.confirm(`Change this household contract to ${selectedProduct?.name}, preserving its paid-through date, holder identities and existing external collection arrangement? R12 will not start or change a collection.`)) return;
      startTransition(async () => {
        setMessage("");
        const result = await changeSharedMembershipProductAction({ organisationId, membershipId: detail.id, productId: selectedProduct.id, amountMinor, frequency: sharedFrequency, reason: String(form.get("reason") ?? "").trim() });
        if (!result.ok) { setMessage(result.error); return; }
        setMessage("Household contract updated. Paid-through access and collection arrangements were preserved."); setEditing(false); router.refresh();
      });
      return;
    }
    if (isSharedProduct && !detail.shared_contract) {
      if (!conversionPerson) { setMessage("Search for and select the additional covered member before converting this membership."); return; }
      const reason = String(form.get("reason") ?? "");
      if (reason.trim().length < 8) { setMessage("Add a clear reason for the household conversion."); return; }
      const amountMinor = /^\d+(?:\.\d{1,2})?$/.test(sharedAmount.trim()) ? Math.round(Number(sharedAmount) * 100) : NaN;
      if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0) { setMessage("Enter the agreed household amount before converting."); return; }
      if (!window.confirm(`Convert this membership to ${selectedProduct?.name}, keep ${currentPayerName} as payer and add ${conversionPerson.displayName} as a covered ${conversionRole === "child" ? "Junior" : conversionRole === "adult" ? "Adult" : "member"}? Current payment arrangements and paid-through dates will remain unchanged.`)) return;
      startTransition(async () => {
        setMessage("");
        const result = await convertMembershipToSharedAction({ organisationId, membershipId: detail.id, productId: String(form.get("productId")), payerCustomerId: currentPayerCustomerId, additionalCustomerId: conversionPerson.id, coverageRole: conversionRole, amountMinor, frequency: sharedFrequency, reason: reason.trim() });
        if (!result.ok) { setMessage(result.error); return; }
        setMessage("Household membership saved. The existing payer and collection arrangement were preserved."); setEditing(false); setConversionPerson(undefined); router.refresh();
      });
      return;
    }
    if (isSharedProduct && detail.shared_contract && selectedProduct?.id !== detail.product_id) { setMessage("Changing an existing household contract type needs a reviewed contract change. No billing was changed."); return; }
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
  function recordManualPayment(form: FormData) {
    const parseAmount = (raw: FormDataEntryValue | null) => {
      const value = String(raw ?? "").trim();
      return /^\d+(?:\.\d{1,2})?$/.test(value) ? Math.round(Number(value) * 100) : NaN;
    };
    const amountMinor = parseAmount(form.get("amount"));
    const receiptAmountMinor = parseAmount(form.get("receiptAmount"));
    if (!Number.isSafeInteger(amountMinor) || amountMinor < 1 || !Number.isSafeInteger(receiptAmountMinor) || receiptAmountMinor < amountMinor) {
      setMessage("Enter the allocation and total amount actually received."); return;
    }
    const periodEnd = String(form.get("periodEnd") ?? "");
    if (!window.confirm(`Record ${money(amountMinor, "GBP")} of ${money(receiptAmountMinor, "GBP")} received by ${paymentMethod.replaceAll("_", " ")} for membership period ${String(form.get("periodStart") ?? "")} to ${periodEnd}? Existing coverage will not be extended twice.`)) return;
    startTransition(async () => {
      setMessage("");
      const result = await recordManualMembershipPaymentAllocationAction({
        organisationId, customerId: detail.shared_contract ? currentPayerCustomerId : customerId, membershipId: detail.id, locationId: String(form.get("locationId") ?? ""),
        method: paymentMethod, amountMinor, receiptAmountMinor, receiptDate: String(form.get("receiptDate") ?? ""),
        periodStart: String(form.get("periodStart") ?? ""), periodEnd,
        externalReference: String(form.get("externalReference") ?? ""), note: String(form.get("note") ?? ""), idempotencyKey: paymentKey,
        existingReceiptId: receiptMode === "existing" ? selectedReceiptId : undefined,
      });
      if (!result.ok) { setMessage(result.error); return; }
      setMessage(result.alreadyRecorded ? "This submission was already recorded; the existing receipt and allocation are shown below." : `Payment recorded. Membership is paid through ${formatClubDate(result.paidThrough)}.`);
      const nextStart = nextDate(result.paidThrough);
      setPaymentPeriodStart(nextStart); setPaymentPeriodEnd(monthlyPeriodEnd(nextStart));
      setPaymentKey(crypto.randomUUID()); setPaymentOpen(false); router.refresh();
    });
  }
  const providerLabel = detail.billing_arrangement ? `${detail.billing_arrangement.provider_type ?? "Payment provider"} · ${detail.billing_arrangement.payment_method_family ?? "method not recorded"} · ${detail.billing_arrangement.state ?? "status unavailable"}` : undefined;
  return <section className={styles.manager}>
    {canRecordCash ? <details><summary>Confirm cash payer</summary><p className="muted">This records cash as the expected method for this membership holder. Existing payment history is retained. A live Stripe or GoCardless arrangement must be reviewed first.</p><form onSubmit={event=>{event.preventDefault();startTransition(async()=>{const result=await confirmMadhouseCashPayerAction({organisationId,membershipId:detail.id,customerId:currentPayerCustomerId,reason:cashReason});setMessage(result.ok?"Cash payer confirmed. Existing provider records and coverage were preserved.":result.error);if(result.ok){setCashReason("");router.refresh();}});}}><label>Reason for confirmation<input value={cashReason} minLength={8} maxLength={500} onChange={event=>setCashReason(event.target.value)} required /></label><button type="submit" className="secondary" disabled={pending||cashReason.trim().length<8}>Confirm cash payer</button></form></details> : null}
    <div className={styles.membershipTools}>
      <div>{providerLabel ? <span>{providerLabel}{detail.billing_arrangement?.provider_subscription_reference ? ` · Ref ${detail.billing_arrangement.provider_subscription_reference}` : ""}</span> : null}{detail.shared_contract ? <span>Managed through household agreement</span> : null}{providerManaged ? <span>Paid-through status follows verified provider records</span> : null}</div>
    </div>
    {canManage && detail.status !== "cancelled" ? <div className={styles.membershipActions}>
      {canRecordCash && !detail.is_lifetime && !detail.has_billing_obligation && (!providerManaged || detail.billing_arrangement?.collection_control === "external") ? <button className="secondary" type="button" aria-pressed={paymentOpen} onClick={() => { setPaymentOpen(value => !value); setMessage(""); }}>{paymentOpen ? "Close payment" : "Record payment"}</button> : <span />}
      <button className="secondary" type="button" onClick={() => { if (!editing) { setEditDraft({ productId: detail.product_id, status: detail.status === "cancelled" ? "expired" : detail.status, startsOn: clubDateInput(detail.starts_at), endsOn: detail.is_lifetime ? "" : membershipPaidThroughDateInput(detail.ends_at), reason: "" }); setConversionPerson(undefined); setSharedAmount(configuredProduct?.name === "Couples Membership" ? (configuredProduct.priceMinor / 100).toFixed(2) : familyTerms?.amountMinor ? (familyTerms.amountMinor / 100).toFixed(2) : ""); setSharedFrequency((familyTerms?.frequency ?? "monthly") as typeof sharedFrequency); } setEditing(value => !value); setMessage(""); }}>{editing ? "Close editor" : "Edit membership"}</button>
      <button className="secondary" type="button" aria-pressed={cancelOpen} onClick={() => setCancelOpen(value => !value)}>{cancelOpen ? "Close cancellation" : "Cancel membership"}</button>
    </div> : null}
    {editing ? <form onSubmit={event => { event.preventDefault(); update(new FormData(event.currentTarget)); }} className={styles.manager}>
      <label>Membership product<select name="productId" value={editDraft.productId} disabled={detail.shared_contract && !canManageFamilyPricing} onChange={event => { const next = productOptions.find(product => product.id === event.target.value); setEditDraft(value => ({ ...value, productId: event.target.value })); setSharedAmount(next?.name === "Couples Membership" ? (next.priceMinor / 100).toFixed(2) : next?.name === "Family Membership" ? familyTerms?.amountMinor ? (familyTerms.amountMinor / 100).toFixed(2) : "" : ""); setSharedFrequency((next?.name === "Couples Membership" ? "monthly" : familyTerms?.frequency ?? "monthly") as typeof sharedFrequency); }}>{productOptions.map(product => <option key={product.id} value={product.id}>{product.name}{product.isLifetime ? " · Lifetime" : product.fixedTermValue ? ` · ${product.fixedTermValue} ${product.fixedTermUnit} fixed term` : ` · ${product.billing}`}{product.archivedAt || product.legacyImportCategory ? " · existing record" : ""}</option>)}</select></label>
      <label>Status<select name="status" value={editDraft.status} onChange={event => setEditDraft(value => ({ ...value, status: event.target.value as typeof value.status }))} disabled={detail.status === "cancelled"}><option value="active">Active</option><option value="paused">Paused</option><option value="expired">Lapsed</option></select></label>
      <label>Start date<input name="startsOn" type="date" required value={editDraft.startsOn} onChange={event => setEditDraft(value => ({ ...value, startsOn: event.target.value }))} /></label>
      <label>Paid through / expiry date<input name="endsOn" type="date" value={editDraft.endsOn} onChange={event => setEditDraft(value => ({ ...value, endsOn: event.target.value }))} disabled={detail.is_lifetime} /></label>
      {detail.is_lifetime ? <p className="muted">This verified lifetime product has no expiry date.</p> : providerManaged ? <p className="muted">You can correct membership validity here. This does not change the existing provider, amount, payment method, collection date or authority.</p> : null}
      {membershipSupportsAdditionalPerson(editingProduct?.name) && (!detail.shared_contract || editingProduct?.id !== detail.product_id) ? <div className="membership-household-conversion-fields"><p><strong>Household terms</strong> · Payer {currentPayerName} · Paid through {detail.ends_at ? membershipPaidThroughDate(detail.ends_at) : "not recorded"}. Saving terms does not start or change a provider collection.</p>
        {!detail.shared_contract ? <HouseholdPersonPicker organisationId={organisationId} membershipId={detail.id} excludedCustomerIds={[currentPayerCustomerId]} onSelect={setConversionPerson} onRoleChange={setConversionRole} heading="Add an existing covered member" initialRole="other" /> : <p className="muted">Current covered people and payer remain linked. Family-to-Couples conversion requires at most two covered people.</p>}
        <label>Household payment · agreed recurring amount (£)<input inputMode="decimal" required value={sharedAmount} onChange={event => setSharedAmount(event.target.value)} placeholder={editingProduct?.name === "Couples Membership" ? "45.00" : "Agreed Family amount"} /></label>
        <label>Billing frequency<select value={sharedFrequency} onChange={event => setSharedFrequency(event.target.value as typeof sharedFrequency)}><option value="weekly">Weekly</option><option value="monthly">Monthly</option><option value="quarterly">Quarterly</option><option value="annual">Annual</option><option value="other">Other</option></select></label>
      </div> : null}
      {detail.shared_contract && editingProduct && !membershipSupportsAdditionalPerson(editingProduct.name) && editingProduct.id !== detail.product_id ? <p className="muted">To change to an individual membership, first remove everyone except the responsible payer from Household members below. The paid-through date and provider arrangement will be preserved.</p> : null}
      {detail.shared_contract ? <p className="muted">This household contract already exists. Manage its payer and covered people below; product and payment terms stay unchanged here.</p> : null}
      <label>Reason for change<textarea name="reason" value={editDraft.reason} onChange={event => setEditDraft(value => ({ ...value, reason: event.target.value }))} required minLength={8} maxLength={500} /></label>
      <div className={styles.actions}><button className="primary" disabled={pending} type="submit">{pending ? "Saving…" : "Save membership"}</button><button className="secondary" type="button" disabled={pending} onClick={() => setEditing(false)}>Cancel</button></div>
    </form> : null}
    {membershipSupportsAdditionalPerson(configuredProduct?.name ?? detail.product_name) ? <ClubMembershipHousehold organisationId={organisationId} membershipId={detail.id} holders={household} canManage={canManageHousehold} /> : null}
    {detail.shared_contract && configuredProduct?.name.toLowerCase().includes("family") && canManageFamilyPricing ? <details className={styles.paymentHistory}><summary>Negotiated Family terms</summary><ClubFamilyContractTerms organisationId={organisationId} membershipId={detail.id} currentAmountMinor={familyTerms?.amountMinor} currentFrequency={familyTerms?.frequency} currentState={familyTerms?.state} paidThroughDate={familyTerms?.paidThroughDate ?? (detail.ends_at ? membershipPaidThroughDateInput(detail.ends_at) : undefined)} /></details> : null}
    <div className={styles.membershipSummary} aria-label="Membership and payment summary">
      <div><span>Membership</span><strong>{detail.product_name} · {detail.status}</strong></div>
      <div><span>Agreed price</span><strong>{detail.shared_contract_terms?.amount_minor != null ? money(detail.shared_contract_terms.amount_minor, detail.shared_contract_terms.currency ?? "GBP") : detail.billing_arrangement?.amount_minor != null ? money(detail.billing_arrangement.amount_minor, detail.billing_arrangement.currency ?? "GBP") : configuredProduct && Number.isSafeInteger(configuredProduct.priceMinor) ? money(configuredProduct.priceMinor, "GBP") : "Not recorded"}</strong></div>
      <div><span>Payment method</span><strong>{detail.billing_arrangement?.payment_method_family ?? detail.billing_arrangement?.provider_type ?? (detail.payments[0]?.method === "bank_transfer" ? "Bank transfer" : detail.payments[0]?.method === "external_card" ? "External card" : detail.payments[0]?.method === "cash" ? "Cash" : "External · not recorded in R12")}</strong></div>
      <div><span>Paid through</span><strong>{paidThroughBoundary ? membershipPaidThroughDate(paidThroughBoundary) : detail.is_lifetime ? "Lifetime" : "Not recorded"}</strong></div>
      {detail.billing_arrangement ? <>
        <div><span>Current collection</span><strong>{Number.isSafeInteger(detail.billing_arrangement.amount_minor) && Number(detail.billing_arrangement.amount_minor) > 0 ? `${money(Number(detail.billing_arrangement.amount_minor), detail.billing_arrangement.currency ?? "GBP")} / ${detail.billing_arrangement.frequency ?? "frequency unverified"}` : "Amount not verified"}</strong><small>{detail.billing_arrangement.provider_type === "gocardless" ? "GoCardless Direct Debit" : detail.billing_arrangement.stripe_merchant_entity === "madhouse_franchise" ? "Stripe · Madhouse Franchise" : detail.billing_arrangement.provider_type ?? "Provider unavailable"} · {detail.billing_arrangement.collection_status ?? detail.billing_arrangement.state ?? "status not confirmed"}</small></div>
        <div><span>Last successful payment</span><strong>{detail.billing_arrangement.last_successful_payment_at ? formatClubDate(detail.billing_arrangement.last_successful_payment_at) : "No successful payment recorded"}</strong></div>
        <div><span>Next due date</span><strong>{detail.billing_arrangement.next_due_at ? formatClubDate(detail.billing_arrangement.next_due_at) : "Not scheduled in R12"}</strong></div>
      </> : <div><span>Next due date</span><strong>Not scheduled in R12</strong></div>}
      {detail.shared_contract ? <div className={styles.membershipSummaryWide}><span>Responsible payer and covered members</span><strong>{household.filter(holder => holder.billingContact).map(holder => holder.displayName).join(", ") || "Payer not recorded"} pays · {household.map(holder => `${holder.displayName}${holder.billingContact ? " (payer)" : ""}`).join(", ") || "Covered members unavailable"}</strong></div> : null}
      {detail.payments[0] ? <div><span>Latest recorded payment</span><strong>{money(detail.payments[0].amount_minor, detail.payments[0].currency)} · {detail.payments[0].state ?? "status unavailable"}</strong><small>{detail.payments[0].payment_received_at ? formatClubDate(detail.payments[0].payment_received_at) : "Date unavailable"}</small></div> : null}
      {!detail.payments[0] && latestLinkedProviderPayment ? <div><span>Last linked provider payment</span><strong>{money(latestLinkedProviderPayment.amount_minor, latestLinkedProviderPayment.currency)} · {latestLinkedProviderPayment.status}</strong><small>{latestLinkedProviderPayment.date ? formatClubDate(latestLinkedProviderPayment.date) : "Date unavailable"} · linked to this membership</small></div> : null}
    </div>
    {canRecordCash && detail.status !== "cancelled" && !detail.is_lifetime
      && !detail.has_billing_obligation && (!providerManaged || detail.billing_arrangement?.collection_control === "external") && paymentOpen ? <div className="club-cash-member-payment">
      <form key={`${receiptMode}:${selectedReceiptId}`} action={recordManualPayment} className={styles.cashForm}>
        <h3>Payment received externally</h3>
        <div className={styles.receiptMode} role="group" aria-label="Receipt selection"><button type="button" className={receiptMode === "new" ? "primary" : "secondary"} onClick={() => { setReceiptMode("new"); setSelectedReceiptId(""); }}>New receipt</button><button type="button" className={receiptMode === "existing" ? "primary" : "secondary"} disabled={!availableReceipts.length} onClick={() => { const first = availableReceipts[0]; setReceiptMode("existing"); setSelectedReceiptId(first?.id ?? ""); if (first) setPaymentMethod(first.method); }}>Allocate existing receipt</button></div>
        {receiptMode === "existing" ? <><label>Existing receipt<select value={selectedReceiptId} onChange={event => { const receipt = availableReceipts.find(item => item.id === event.currentTarget.value); setSelectedReceiptId(event.currentTarget.value); if (receipt) setPaymentMethod(receipt.method); }} required><option value="">Select receipt</option>{availableReceipts.map(receipt => <option key={receipt.id} value={receipt.id}>{receipt.external_reference || `Receipt ${receipt.id.slice(0, 8)}`} · {money(receipt.remaining_minor, receipt.currency)} remaining of {money(receipt.amount_minor, receipt.currency)} · {formatClubDate(receipt.payment_received_at)}</option>)}</select></label>{(() => { const receipt = availableReceipts.find(item => item.id === selectedReceiptId); return receipt ? <p className={styles.receiptBalance}><strong>Total received {money(receipt.amount_minor, receipt.currency)}</strong><span>Allocated {money(receipt.allocated_minor, receipt.currency)} · Remaining {money(receipt.remaining_minor, receipt.currency)}</span></p> : null; })()}</> : null}
        <p className="muted">{detail.shared_contract ? `Household payer ${currentPayerName}; agreed allocation ${money(detail.shared_contract_terms?.amount_minor ?? familyTerms?.amountMinor ?? 0, detail.shared_contract_terms?.currency ?? "GBP")}. ` : ""}One receipt can fund separate membership allocations. No provider collection is created or changed.</p>
        {providerManaged ? <p role="status">Club Manager remains responsible for the external collection.</p> : null}
        <label>Payment method<select name={receiptMode === "new" ? "method" : undefined} value={paymentMethod} disabled={receiptMode === "existing"} onChange={event => setPaymentMethod(event.currentTarget.value as typeof paymentMethod)}><option value="bank_transfer">Bank transfer</option><option value="cash">Cash</option><option value="external_card">External card</option></select>{receiptMode === "existing" ? <input type="hidden" name="method" value={paymentMethod} /> : null}</label>
        <label>Venue<select name={receiptMode === "new" ? "locationId" : undefined} required defaultValue={availableReceipts.find(item => item.id === selectedReceiptId)?.location_id ?? ""} disabled={receiptMode === "existing"}><option value="" disabled>Choose venue</option>{locations.filter(location => location.active).map(location => <option key={location.id} value={location.id}>{location.name}</option>)}</select>{receiptMode === "existing" ? <input type="hidden" name="locationId" value={availableReceipts.find(item => item.id === selectedReceiptId)?.location_id ?? ""} /> : null}</label>
        <label>Amount allocated to this membership (£)<input name="amount" inputMode="decimal" type="number" min="0.01" step="0.01" defaultValue={(detail.shared_contract_terms?.amount_minor ?? familyTerms?.amountMinor ?? configuredProduct?.priceMinor) ? ((detail.shared_contract_terms?.amount_minor ?? familyTerms?.amountMinor ?? configuredProduct?.priceMinor ?? 0) / 100).toFixed(2) : ""} required /></label>
        <label>Total payment received (£)<input name="receiptAmount" inputMode="decimal" type="number" min="0.01" step="0.01" defaultValue={availableReceipts.find(item => item.id === selectedReceiptId) ? (availableReceipts.find(item => item.id === selectedReceiptId)!.amount_minor / 100).toFixed(2) : (detail.shared_contract_terms?.amount_minor ?? familyTerms?.amountMinor ?? configuredProduct?.priceMinor) ? ((detail.shared_contract_terms?.amount_minor ?? familyTerms?.amountMinor ?? configuredProduct?.priceMinor ?? 0) / 100).toFixed(2) : ""} readOnly={receiptMode === "existing"} required /></label>
        <label>Actual date paid<input name="receiptDate" type="date" max={today()} defaultValue={availableReceipts.find(item => item.id === selectedReceiptId)?.payment_received_at.slice(0, 10) ?? today()} readOnly={receiptMode === "existing"} required /></label>
        <label>Membership period starts<input name="periodStart" type="date" value={paymentPeriodStart} onChange={event => { setPaymentPeriodStart(event.currentTarget.value); setPaymentPeriodEnd(monthlyPeriodEnd(event.currentTarget.value)); }} required /></label>
        <label>Membership period ends<input name="periodEnd" type="date" value={paymentPeriodEnd} onChange={event => setPaymentPeriodEnd(event.currentTarget.value)} required /></label>
        <p className="muted">Choose the next period at the existing paid-through boundary, a period paid before it starts, or a historical period already covered by a staff correction. Overdue payments never restart the billing cycle today.</p>
        <label>Payment reference (optional)<input name="externalReference" maxLength={200} defaultValue={availableReceipts.find(item => item.id === selectedReceiptId)?.external_reference ?? ""} readOnly={receiptMode === "existing"} placeholder="Leave blank if none was supplied" /></label>
        <label>Notes<textarea name="note" minLength={8} maxLength={500} required defaultValue={availableReceipts.find(item => item.id === selectedReceiptId)?.evidence_note ?? ""} readOnly={receiptMode === "existing"} placeholder="For example: bank transfer received; checked against statement" /></label>
        <div className={styles.actions}><button className="primary" type="submit" disabled={pending}>{pending ? "Recording…" : "Confirm payment received"}</button><button className="secondary" type="button" disabled={pending} onClick={() => setPaymentOpen(false)}>Cancel</button></div>
      </form>
    </div> : null}
      {detail.has_billing_obligation ? <p className="muted">This membership uses its existing billing schedule. Reconcile receipts against that obligation.</p> : null}
    {canManage && detail.status !== "cancelled" ? <div className={styles.cancellation}>{stripeCancellationScheduled ? <button className="secondary" type="button" disabled={pending} onClick={() => { if (!window.confirm("Ask Stripe to remove this future cancellation and restore the previous R12 membership expiry?")) return; startTransition(async () => { const result = await reverseStripeMembershipCancellationAction({ organisationId, membershipId: detail.id, idempotencyKey: crypto.randomUUID() }); setMessage(result.ok ? result.message ?? "Cancellation reversed." : result.error); if (result.ok) router.refresh(); }); }}>{pending ? "Reversing…" : "Reverse scheduled cancellation"}</button> : null}{cancelOpen ? <div><p className="muted">Final access date: {detail.ends_at ? formatClubDate(detail.ends_at) : "not recorded"}. Outstanding obligations: {obligations.filter(row => !["paid", "cancelled", "waived"].includes(row.state)).length ? obligations.filter(row => !["paid", "cancelled", "waived"].includes(row.state)).map(row => `${money(row.amount_minor, row.currency)} due ${formatClubDate(row.next_due_at)} (${row.state})`).join("; ") : "none recorded"}.</p>{detail.billing_arrangement?.provider_type === "gocardless" && detail.billing_arrangement.collection_control === "r12" ? <p role="alert">GoCardless can only cancel this mandate immediately; this screen cannot schedule a future mandate stop. Select today for provider-confirmed cancellation, or no change will be made.</p> : detail.billing_arrangement?.collection_control === "external" ? <p role="alert">Club Manager still controls this collection. Schedule its cancellation there on the effective date and verify it; R12 cannot stop it.</p> : null}<label>Agreed final access date<input type="date" value={cancelDate} onChange={event => setCancelDate(event.target.value)} min={today()} max={detail.ends_at ? membershipPaidThroughDateInput(detail.ends_at) : undefined} /></label><label>Reason<textarea value={cancelReason} onChange={event => setCancelReason(event.target.value)} minLength={8} maxLength={500} /></label>{detail.billing_arrangement?.provider_type === "stripe" && detail.billing_arrangement.collection_control === "r12" ? <button className="primary" type="button" disabled={pending || cancelReason.trim().length < 8 || !cancelDate} onClick={() => { if (!window.confirm(`Ask Stripe to stop this subscription on ${cancelDate}, then record the same membership end date?`)) return; startTransition(async () => { const result = await scheduleStripeMembershipCancellationAction({ organisationId, membershipId: detail.id, effectiveAt: membershipEndBoundaryFromPaidThroughDate(cancelDate), reason: cancelReason.trim(), idempotencyKey: crypto.randomUUID() }); setMessage(result.ok ? result.message ?? "Stripe confirmed cancellation." : result.error); if (result.ok) { setCancelOpen(false); router.refresh(); } }); }}>{pending ? "Confirming with Stripe…" : "Confirm cancellation with Stripe"}</button> : detail.billing_arrangement?.provider_type === "gocardless" && detail.billing_arrangement.collection_control === "r12" && cancelDate === today() ? <button className="primary" type="button" disabled={pending || cancelReason.trim().length < 8} onClick={() => { if (!window.confirm("Cancel the active GoCardless mandate today? Any pending GoCardless collections may also be affected. Access will remain through today.")) return; startTransition(async () => { const result = await cancelGoCardlessMembershipArrangementAction({ organisationId, membershipId: detail.id, effectiveAt: membershipEndBoundaryFromPaidThroughDate(cancelDate), reason: cancelReason.trim() }); setMessage(result.ok ? result.message ?? "GoCardless confirmed cancellation." : result.error); if (result.ok) { setCancelOpen(false); router.refresh(); } }); }}>{pending ? "Confirming with GoCardless…" : "Cancel mandate with GoCardless"}</button> : !providerManaged || detail.billing_arrangement?.collection_control === "external" ? <button className="primary" type="button" disabled={pending || cancelReason.trim().length < 8 || !cancelDate} onClick={() => { if (!window.confirm(`Schedule membership end for ${cancelDate}? ${detail.billing_arrangement?.collection_control === "external" ? "Club Manager cancellation remains a separate required action." : "No provider collection will be changed."}`)) return; startTransition(async () => { const result = await endMembershipAction({ organisationId, membershipId: detail.id, effectiveAt: membershipEndBoundaryFromPaidThroughDate(cancelDate), reason: cancelReason.trim() }); setMessage(result.ok ? detail.billing_arrangement?.collection_control === "external" ? "Membership end recorded. Club Manager must still confirm cancellation of its collection." : "Membership end recorded; no provider collection was changed." : result.error); if (result.ok) { setCancelOpen(false); router.refresh(); } }); }}>{pending ? "Saving…" : "Confirm membership end"}</button> : null}</div> : null}</div> : null}
    {!detail.shared_contract ? <details className={styles.paymentHistory}><summary>Payment setup and collection</summary><ClubExistingMemberStripePayments organisationId={organisationId} customerId={customerId} membershipId={detail.id} activeMembership={detail.status === "active"} lifetime={detail.is_lifetime} obligations={obligations} canManage={canManageStripePayments} canTakePayment={canTakePayment} arrangement={detail.billing_arrangement} setupFlows={stripeSetupFlows} allowSyntheticHandover={allowSyntheticHandover} /></details> : null}
    {detail.shared_contract ? <p className="muted">Payments are managed through the verified shared payer agreement.</p> : null}
    <details className={styles.paymentHistory}><summary>View payment history <span>{detail.payments.length + distinctProviderPayments.length}</span></summary>{detail.payments.length || distinctProviderPayments.length ? <div>{detail.payments.map(payment => <div className="club-detail-row" key={`${payment.kind}:${payment.id}`}><span>{payment.method ?? payment.kind} · {payment.state ?? "recorded"}<small>{payment.payment_received_at ? new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", dateStyle: "medium", timeStyle: "short" }).format(new Date(payment.payment_received_at)) : "Date not recorded"}{payment.billing_period_start && payment.billing_period_end ? ` · Period ${formatClubDate(payment.billing_period_start)}–${formatClubDate(payment.billing_period_end)}` : payment.paid_through_date ? ` · Covered through ${formatClubDate(payment.paid_through_date)}` : ""}{payment.receipt_amount_minor && payment.receipt_amount_minor > payment.amount_minor ? ` · From ${money(payment.receipt_amount_minor, payment.currency)} receipt` : ""}{payment.external_reference ? ` · Ref ${payment.external_reference}` : ""}{payment.evidence_note ? ` · ${payment.evidence_note}` : ""}</small></span><strong>{money(payment.amount_minor, payment.currency)}</strong></div>)}{distinctProviderPayments.map(payment => <div className="club-detail-row" key={`${payment.provider}:${payment.id}`}><span>{payment.provider === "stripe" ? `Stripe · ${payment.merchant ?? "Merchant"}` : "GoCardless"} · {payment.status}<small>{payment.date ? formatClubDate(payment.date) : "Date unavailable"}{payment.coverage_start ? ` · Covered ${formatClubDate(payment.coverage_start)}–${formatClubDate(payment.coverage_end)}` : " · Coverage not recorded"}{payment.reference ? ` · Ref ${payment.reference}` : ""}</small></span><strong>{money(payment.amount_minor, payment.currency)}</strong></div>)}</div> : <p className="muted">No payment history is recorded for this membership.</p>}</details>
    {message ? <p role="status" className="muted">{message}</p> : null}
  </section>;
}
