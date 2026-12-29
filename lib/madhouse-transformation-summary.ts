export type TransformationPaymentRow = { payment_status: string; amount_minor: number };

export function formatMadhouseIntakeName(value: string) {
  if (value === "madhouse-10-week-2027") return "January 2027";
  return value.replace(/^madhouse-10-week-/i, "").replaceAll("-", " ").replace(/\b\w/g, letter => letter.toUpperCase());
}

export function summarizeMadhouseTransformation(participants: TransformationPaymentRow[], requests: TransformationPaymentRow[]) {
  const confirmed = participants.filter(row => row.payment_status.toLowerCase() === "paid");
  const awaiting = requests.filter(row => row.payment_status.toLowerCase() === "awaiting_paypal");
  return {
    confirmedParticipants: confirmed.length,
    awaitingPayment: awaiting.length,
    confirmedRevenueMinor: confirmed.reduce((sum, row) => sum + row.amount_minor, 0),
    pendingRevenueMinor: awaiting.reduce((sum, row) => sum + row.amount_minor, 0),
  };
}
