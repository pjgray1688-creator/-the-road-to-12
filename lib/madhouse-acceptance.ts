/** Exact-recipient controls for the operator-run Madhouse acceptance window. */
const APPROVED_MADHOUSE_ACCEPTANCE_RECIPIENTS = new Set([
  "testing@r12.live",
  "testing2@r12.live",
]);

export function madhouseAcceptanceRecipients(value = process.env.R12_MADHOUSE_ACCEPTANCE_TEST_RECIPIENTS): Set<string> {
  return new Set((value ?? "").split(",").map(email => email.trim().toLowerCase())
    .filter(email => APPROVED_MADHOUSE_ACCEPTANCE_RECIPIENTS.has(email)));
}

export function isMadhouseAcceptanceRecipient(email: string | null | undefined, value?: string): boolean {
  return Boolean(email && madhouseAcceptanceRecipients(value).has(email.trim().toLowerCase()));
}

export function madhouseInvitationDeliveryMode(env: Record<string, string | undefined> = process.env) {
  const secret = env.R12_MADHOUSE_MEMBER_INVITATION_TOKEN_SECRET;
  const acceptanceOnly = env.R12_MADHOUSE_ACCEPTANCE_INVITATIONS_ENABLED === "true"
    && madhouseAcceptanceRecipients(env.R12_MADHOUSE_ACCEPTANCE_TEST_RECIPIENTS).size > 0;
  return { enabled: (acceptanceOnly || env.R12_MADHOUSE_MEMBER_INVITATIONS_ENABLED === "true") && Boolean(secret), acceptanceOnly };
}
