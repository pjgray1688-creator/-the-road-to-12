export type MadhouseInvitationPreviewRow = {
  customer_id?: string;
  state?: string;
  eligibility?: string;
  masked_email?: string;
  sendable?: boolean;
  invite_expires_at?: string | null;
};

export function memberInvitationView(rows: MadhouseInvitationPreviewRow[], customerId: string) {
  const row = rows.find(item => item.customer_id === customerId);
  if (!row) return { state: "not_eligible", eligibility: "not eligible for invitation", sendable: false };
  return {
    state: row.state ?? "not_invited",
    eligibility: row.eligibility ?? "review",
    ...(row.masked_email ? { maskedEmail: row.masked_email } : {}),
    sendable: row.sendable === true,
    ...(row.invite_expires_at ? { expiresAt: row.invite_expires_at } : {}),
  };
}
