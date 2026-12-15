import { MADHOUSE_PRODUCTION_ORGANISATION, madhouseServerOrganisationId } from "@/lib/madhouse-server-tenant";

const APPROVED_MADHOUSE_ACCEPTANCE_RECIPIENTS = new Set(["testing@r12.live", "testing2@r12.live"]);

/** The environment may narrow this list, but cannot add a recipient. */
export function madhouseAcceptanceRecipients(value = process.env.R12_MADHOUSE_ACCEPTANCE_TEST_RECIPIENTS): Set<string> {
  return new Set((value ?? "").split(",").map(email => email.trim().toLowerCase())
    .filter(email => APPROVED_MADHOUSE_ACCEPTANCE_RECIPIENTS.has(email)));
}

export function isMadhouseAcceptanceRecipient(email: string | null | undefined, value?: string): boolean {
  return Boolean(email && madhouseAcceptanceRecipients(value).has(email.trim().toLowerCase()));
}

export function madhouseInvitationDeliveryMode(env: Record<string, string | undefined> = process.env) {
  const secret = env.R12_MADHOUSE_MEMBER_INVITATION_TOKEN_SECRET;
  const requestedAcceptance = env.R12_MADHOUSE_ACCEPTANCE_INVITATIONS_ENABLED === "true"
    && madhouseAcceptanceRecipients(env.R12_MADHOUSE_ACCEPTANCE_TEST_RECIPIENTS).size > 0;
  const acceptanceOnly = requestedAcceptance
    && madhouseServerOrganisationId(env as Parameters<typeof madhouseServerOrganisationId>[0]) === MADHOUSE_PRODUCTION_ORGANISATION;
  return { enabled: (acceptanceOnly || env.R12_MADHOUSE_MEMBER_INVITATIONS_ENABLED === "true") && Boolean(secret), acceptanceOnly };
}
