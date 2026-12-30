export type MemberRecoveryObligation = {
  id: string;
  state: string;
  amount_minor: number;
  currency: string;
  next_due_at?: string | null;
};

/** Only obligations that can safely be offered for recovery belong on the dashboard. */
export function listActionableRecoveryObligations(rows: unknown, now = Date.now()): MemberRecoveryObligation[] {
  if (!Array.isArray(rows)) return [];
  return rows.flatMap((value) => {
    if (!value || typeof value !== "object") return [];
    const row = value as Record<string, unknown>;
    if (typeof row.id !== "string" || !row.id || !Number.isSafeInteger(row.amount_minor) || Number(row.amount_minor) < 1) return [];
    const state = String(row.state ?? "");
    if (!["failed", "grace", "overdue"].includes(state)) {
      if (state !== "due" || typeof row.next_due_at !== "string") return [];
      const dueAt = Date.parse(row.next_due_at);
      if (!Number.isFinite(dueAt) || dueAt > now) return [];
    }
    const currency = typeof row.currency === "string" && /^[A-Z]{3}$/i.test(row.currency) ? row.currency.toUpperCase() : "GBP";
    return [{ id: row.id, state, amount_minor: Number(row.amount_minor), currency, next_due_at: typeof row.next_due_at === "string" ? row.next_due_at : null }];
  });
}
