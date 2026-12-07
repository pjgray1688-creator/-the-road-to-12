export type MadhouseJoinPaymentStatus = {
  status: string;
  payment_state?: string | null;
};

export function madhouseJoinPaymentLabel(value: string, join: MadhouseJoinPaymentStatus) {
  if (join.payment_state === "failed") return "Needs attention";
  if (join.payment_state === "confirmed" && (value === "pending" || value === "unavailable")) return "Confirmed";
  if (value === "unavailable" && join.status === "payment_required") return "Payment required";
  if (value === "pending") return join.status === "payment_pending" ? "Processing" : "Pending";
  return ({
    confirmed: "Confirmed",
    failed: "Needs attention",
    required: "Not started",
    not_required: "Not required",
    unavailable: "Temporarily unavailable",
  } as Record<string, string>)[value] ?? value.replaceAll("_", " ");
}
