"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { confirmMadhousePtPayPal, confirmTransformationPayPal } from "@/app/club/programmes/transformation/actions";
import { formatMadhouseIntakeName, summarizeMadhouseTransformation } from "@/lib/madhouse-transformation-summary";
import styles from "./club-transformation-enrolments.module.css";

type Participant = { id: string; member_name: string; member_email: string; payment_status: string; payment_method: string; amount_minor: number; membership_status: string; intake_code: string; pt_credits_granted: number; class_credits_granted: number; programme_start: string; programme_end: string; created_at: string };
type Request = { id: string; reference: string; intake_code: string; member_name: string; email: string; amount_minor: number; payment_status: string; email_state: string; created_at: string };
type PtRequest = { id: string; reference: string; product_name: string; member_name: string; email: string; amount_minor: number; payment_status: string; email_state: string; created_at: string };
type Props = { organisationId: string; rows: Participant[]; requests: Request[]; ptRequests: PtRequest[]; dataAvailable?: boolean };

const pounds = (minor: number) => new Intl.NumberFormat("en-GB", { style: "currency", currency: "GBP" }).format(minor / 100);
const date = (value: string) => {
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? "Date unavailable" : parsed.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
};
const timestamp = (value: string) => {
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? "Date unavailable" : parsed.toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" });
};

export function ClubTransformationEnrolments({ organisationId, rows, requests, ptRequests, dataAvailable = true }: Props) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [notice, setNotice] = useState("");
  const [selected, setSelected] = useState<{ kind: "programme" | "pt"; request: Request | PtRequest }>();

  const summary = summarizeMadhouseTransformation(rows, requests);
  const paid = rows.filter(row => row.payment_status.toLowerCase() === "paid");
  const waiting = requests.filter(row => row.payment_status.toLowerCase() === "awaiting_paypal");

  const confirm = (reference: string) => {
    if (!selected) return;
    startTransition(async () => {
      const result = selected.kind === "programme"
        ? await confirmTransformationPayPal({ organisationId, requestId: selected.request.id, paymentReference: reference })
        : await confirmMadhousePtPayPal({ organisationId, requestId: selected.request.id, paymentReference: reference });
      if (!result.ok) { setNotice(result.error); return; }
      setSelected(undefined);
      setNotice(selected.kind === "programme" ? "Verified PayPal payment recorded. The participant is active." : "Verified PayPal payment recorded. PT package credits are active.");
      router.refresh();
    });
  };

  return <div className={styles.dashboard}>
    <section className={styles.summary} aria-label="Programme summary">
      <Summary label="Confirmed participants" value={dataAvailable ? String(summary.confirmedParticipants) : "—"} detail="Verified programme payments" />
      <Summary label="Awaiting payment" value={dataAvailable ? String(summary.awaitingPayment) : "—"} detail={dataAvailable ? pounds(summary.pendingRevenueMinor) : "Payment data unavailable"} />
      <Summary label="Confirmed programme revenue" value={dataAvailable ? pounds(summary.confirmedRevenueMinor) : "—"} detail="Confirmed transformation enrolments" />
      <Summary label="Pending programme revenue" value={dataAvailable ? pounds(summary.pendingRevenueMinor) : "—"} detail="PayPal requests awaiting confirmation" />
    </section>

    <section className={styles.panel} aria-labelledby="paypal-programme-heading">
      <div className={styles.sectionHeading}><div><h2 id="paypal-programme-heading">Transformation PayPal requests</h2><p>Verify the transaction in PayPal before confirming. A confirmed payment activates the participant.</p></div><span className={styles.count}>{dataAvailable ? `${waiting.length} awaiting` : "—"}</span></div>
      {notice ? <p className={styles.notice} role="status">{notice}</p> : null}
      {!dataAvailable ? <p className={styles.empty}>Payment requests could not be loaded. Summary and request totals are withheld.</p> : requests.length ? <RequestTable requests={requests} onConfirm={request => setSelected({ kind: "programme", request })} /> : <p className={styles.empty}>No transformation payment requests have been recorded.</p>}
    </section>

    <section className={styles.panel} aria-labelledby="participants-heading">
      <div className={styles.sectionHeading}><div><h2 id="participants-heading">Participants</h2><p>Confirmed enrolments and the programme package entitlement assigned to each member.</p></div><span className={styles.count}>{dataAvailable ? paid.length : "—"} confirmed</span></div>
      {!dataAvailable ? <p className={styles.empty}>Participant records could not be loaded.</p> : paid.length ? <div className={styles.tableWrap}><table className={`${styles.table} ${styles.participantTable}`}><thead><tr><th>Member</th><th>Membership</th><th>Intake</th><th>Payment</th><th>PT entitlement</th><th>Class entitlement</th><th>Programme dates</th></tr></thead><tbody>{paid.map(row => <tr key={row.id}>
        <td><strong>{row.member_name}</strong><small>{row.member_email}</small></td>
        <td><span className={styles.status}>{row.membership_status}</span></td>
        <td>{formatMadhouseIntakeName(row.intake_code)}</td>
        <td><strong>{pounds(row.amount_minor)}</strong><small>{row.payment_method}</small></td>
        <td>{row.pt_credits_granted} sessions granted</td>
        <td>{row.class_credits_granted} classes granted</td>
        <td>{date(row.programme_start)} – {date(row.programme_end)}</td>
      </tr>)}</tbody></table></div> : <p className={styles.empty}>No confirmed participants yet.</p>}
    </section>

    <details className={styles.secondary} open={ptRequests.length > 0}>
      <summary>PT package PayPal requests <span>{dataAvailable ? `${ptRequests.filter(row => row.payment_status.toLowerCase() === "awaiting_paypal").length} awaiting` : "—"}</span></summary>
      {!dataAvailable ? <p className={styles.empty}>PT package requests could not be loaded.</p> : ptRequests.length ? <RequestTable requests={ptRequests} onConfirm={request => setSelected({ kind: "pt", request })} pt /> : <p className={styles.empty}>No PT package payment requests have been recorded.</p>}
    </details>

    {selected ? <ConfirmDialog request={selected.request} kind={selected.kind} pending={pending} onCancel={() => !pending && setSelected(undefined)} onConfirm={confirm} /> : null}
  </div>;
}

function Summary({ label, value, detail }: { label: string; value: string; detail: string }) {
  return <article className={styles.metric}><span>{label}</span><strong>{value}</strong><small>{detail}</small></article>;
}

function RequestTable({ requests, onConfirm, pt = false }: { requests: Array<Request | PtRequest>; onConfirm: (request: Request | PtRequest) => void; pt?: boolean }) {
  return <div className={styles.tableWrap}><table className={`${styles.table} ${styles.requestTable}`}><thead><tr><th>Member</th><th>Request reference</th><th>Request date</th>{pt ? <th>Package</th> : <th>Intake</th>}<th>Amount</th><th>Email</th><th>Payment</th><th>Action</th></tr></thead><tbody>{requests.map(request => <tr key={request.id}>
    <td><strong>{request.member_name}</strong><small>{request.email}</small></td>
    <td><code>{request.reference}</code></td>
    <td>{timestamp(request.created_at)}</td>
    <td>{"product_name" in request ? request.product_name : formatMadhouseIntakeName(request.intake_code)}</td>
    <td><strong>{pounds(request.amount_minor)}</strong></td>
    <td><span className={`${styles.badge} ${request.email_state === "sent" ? styles.emailSent : styles.emailPending}`}>{request.email_state === "sent" ? "Email sent" : `Email ${request.email_state.replaceAll("_", " ")}`}</span></td>
    <td><span className={`${styles.badge} ${request.payment_status.toLowerCase() === "awaiting_paypal" ? styles.paymentPending : request.payment_status.toLowerCase() === "paid" ? styles.paymentPaid : styles.emailPending}`}>{request.payment_status.toLowerCase() === "awaiting_paypal" ? "Awaiting payment" : request.payment_status.replaceAll("_", " ")}</span></td>
    <td>{request.payment_status.toLowerCase() === "awaiting_paypal" ? <button type="button" className={styles.confirmButton} onClick={() => onConfirm(request)}>Confirm payment</button> : <span className={styles.noAction}>—</span>}</td>
  </tr>)}</tbody></table></div>;
}

function ConfirmDialog({ request, kind, pending, onCancel, onConfirm }: { request: Request | PtRequest; kind: "programme" | "pt"; pending: boolean; onCancel: () => void; onConfirm: (reference: string) => void }) {
  const [reference, setReference] = useState("");
  const [verified, setVerified] = useState(false);
  return <div className={styles.dialogBackdrop} role="presentation" onMouseDown={event => { if (event.target === event.currentTarget) onCancel(); }}>
    <section className={styles.dialog} role="dialog" aria-modal="true" aria-labelledby="paypal-confirm-title" aria-describedby="paypal-confirm-description">
      <div className={styles.dialogHeader}><div><h2 id="paypal-confirm-title">Confirm verified PayPal payment</h2><p id="paypal-confirm-description">Check the payment in PayPal before recording it in R12.</p></div><button type="button" className={styles.closeButton} onClick={onCancel} disabled={pending} aria-label="Close confirmation">×</button></div>
      <dl className={styles.requestDetails}><div><dt>Member</dt><dd>{request.member_name}</dd></div><div><dt>Request</dt><dd>{request.reference}</dd></div><div><dt>Amount</dt><dd>{pounds(request.amount_minor)}</dd></div><div><dt>Purchase</dt><dd>{kind === "programme" ? `Transformation · ${"intake_code" in request ? formatMadhouseIntakeName(request.intake_code) : ""}` : "product_name" in request ? request.product_name : "PT package"}</dd></div></dl>
      <label className={styles.referenceField}>Genuine PayPal transaction reference<input value={reference} onChange={event => setReference(event.target.value)} maxLength={200} autoComplete="off" required /></label>
      <label className={styles.confirmCheck}><input type="checkbox" checked={verified} onChange={event => setVerified(event.target.checked)} />I have verified this payment in PayPal for the amount shown.</label>
      <div className={styles.dialogActions}><button type="button" className={styles.cancelButton} onClick={onCancel} disabled={pending}>Cancel</button><button type="button" className={styles.confirmButton} disabled={pending || reference.trim().length < 3 || !verified} onClick={() => onConfirm(reference.trim())}>{pending ? "Confirming…" : "Confirm payment"}</button></div>
    </section>
  </div>;
}
