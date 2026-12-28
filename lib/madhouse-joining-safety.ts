import { MADHOUSE_READINESS_QUESTIONS, type ReadinessAnswer } from "@/lib/madhouse-health-screening-content";

export function countDistinctMembershipSales(rows: readonly { customer_id?: unknown }[]) : number | undefined {
  // The sales RPC returns one row per holder. A shared contract is one sale,
  // but every person covered by it belongs in the New members alert.
  if (rows.some(row => typeof row.customer_id !== "string" || row.customer_id.trim().length === 0)) return undefined;
  return new Set(rows.map(row => (row.customer_id as string).trim())).size;
}

export function validateSecondCouplesApplicant(input: {
  firstName: string; lastName: string; email: string; payerEmail: string; phone: string;
  termsAccepted: boolean; answers: Record<string, unknown>; adviceAcknowledged: boolean;
}) {
  if (!input.firstName.trim() || !input.lastName.trim() || !input.email.trim() || !input.phone.trim()) return "Enter the second member’s separate name, email and mobile number.";
  if (input.email.trim().toLowerCase() === input.payerEmail.trim().toLowerCase()) return "The second member must use their own email address.";
  if (!input.termsAccepted) return "The second member must personally accept the agreement and privacy notice.";
  const keys = MADHOUSE_READINESS_QUESTIONS.map(question => question.key);
  if (Object.keys(input.answers).length !== keys.length || keys.some(key => !["yes", "no", "unsure"].includes(String(input.answers[key])))) return "Complete every question in the second member’s health screening.";
  if (keys.some(key => input.answers[key] === "yes" || input.answers[key] === "unsure") && !input.adviceAcknowledged) return "The second member must acknowledge the further health advice guidance.";
  return null;
}

export function verifiedGoCardlessRetryDate(input: {
  eventRetryScheduled: boolean; paymentId: string; currentPaymentId: string; mandateId: string;
  currentMandateId?: string; mandateStatus: string; chargeDate?: string;
}) {
  const date = input.chargeDate && /^\d{4}-\d{2}-\d{2}$/.test(input.chargeDate) ? new Date(`${input.chargeDate}T00:00:00.000Z`) : null;
  const validDate = Boolean(date && Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === input.chargeDate);
  return input.eventRetryScheduled && input.paymentId === input.currentPaymentId
    && input.mandateId === input.currentMandateId && input.mandateStatus === "active"
    && validDate;
}

export function boundedRetrySettlementDate(chargeDate: string, settlementCalendarDays = 5) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(chargeDate) || settlementCalendarDays < 1 || settlementCalendarDays > 7) return null;
  const [year, month, day] = chargeDate.split("-").map(Number);
  const start = new Date(Date.UTC(year, month - 1, day));
  if (start.toISOString().slice(0, 10) !== chargeDate) return null;
  const value = new Date(Date.UTC(year, month - 1, day + settlementCalendarDays));
  return value.toISOString().slice(0, 10);
}

export type MadhouseReadinessAnswer = ReadinessAnswer;
