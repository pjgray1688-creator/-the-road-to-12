export type PaymentSetupEmailState = "pending" | "scheduled" | "processing" | "sent" | "failed" | "unavailable" | "cancelled" | string | null | undefined;

/** Describes durable outbox state without claiming inbox delivery. */
export function paymentSetupEmailLabel(state: PaymentSetupEmailState): string {
  switch (state) {
    case "pending": return "Queued";
    case "scheduled": return "Retry scheduled";
    case "processing": return "Sending";
    case "sent": return "Sent";
    case "failed": return "Failed · staff review needed";
    case "unavailable": return "Email unavailable";
    case "cancelled": return "Cancelled";
    default: return "Not emailed";
  }
}
