export type ClubPaymentAttentionRow = {
  obligation_id?: string | null;
  membership_id: string;
  customer_id?: string | null;
  display_name?: string | null;
  membership_type?: string | null;
  venue_name?: string | null;
  amount_minor: number;
  currency: string;
  next_due_at: string;
  grace_expires_at?: string | null;
  state: string;
  access_suspended: boolean;
  grace_category?: string | null;
  access_status?: string | null;
};

export function summarizePaymentAttention(rows: readonly ClubPaymentAttentionRow[]) {
  const count = (states: readonly string[]) => rows.filter(row => states.includes(row.state)).length;
  return {
    total: rows.length,
    failed: count(["failed"]),
    retrying: count(["retry_scheduled"]),
    processing: count(["payment_pending"]),
    grace: count(["grace"]),
    overdue: count(["overdue", "due"]),
    suspended: rows.filter(row => row.access_suspended).length,
    amountMinor: rows.filter(row => ["due", "failed", "retry_scheduled", "grace", "overdue"].includes(row.state))
      .reduce((sum, row) => sum + (row.currency === "GBP" ? Math.max(0, Number(row.amount_minor) || 0) : 0), 0),
    processingAmountMinor: rows.filter(row => row.state === "payment_pending")
      .reduce((sum, row) => sum + (row.currency === "GBP" ? Math.max(0, Number(row.amount_minor) || 0) : 0), 0),
  };
}

export function filterPaymentAttentionRows(rows: readonly ClubPaymentAttentionRow[], query: string, status: string) {
  const normalized = query.trim().toLocaleLowerCase("en-GB");
  return rows.filter(row => {
    const statusMatches = status === "all"
      || (status === "due_or_overdue" ? ["due", "overdue"].includes(row.state) : status === "suspended" ? row.access_suspended : row.state === status);
    if (!statusMatches) return false;
    if (!normalized) return true;
    return [row.display_name, row.membership_type, row.venue_name, row.access_status]
      .some(value => value?.toLocaleLowerCase("en-GB").includes(normalized));
  });
}
