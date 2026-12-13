type PreviewEmailEnvironment = { VERCEL_ENV?: string; R12_EMAIL_TEST_RECIPIENTS?: string };

/** Preview email egress is deny-by-default and limited to explicitly approved operator inboxes. */
export function isPreviewEmailRecipientAllowed(recipientEmail: string, env: PreviewEmailEnvironment = process.env as PreviewEmailEnvironment): boolean {
  if (env.VERCEL_ENV !== "preview") return true;
  const recipient = recipientEmail.trim().toLowerCase();
  if (!recipient) return false;
  const allowed = new Set((env.R12_EMAIL_TEST_RECIPIENTS ?? "").split(",").map(value => value.trim().toLowerCase()).filter(Boolean));
  return allowed.size > 0 && allowed.has(recipient);
}
