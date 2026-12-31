export type ClubPaymentSetupQueueRow = {
  membership_id?: string;
  customer_id?: string;
  member_name?: string;
  email?: string | null;
  membership_name?: string;
  venue?: string | null;
  covered_people?: number | null;
  arrangement_id?: string | null;
  provider_type?: string | null;
  provider_authority_state?: string | null;
  collection_status?: string | null;
  collection_control?: string | null;
  arrangement_state?: string | null;
  expected_method?: string | null;
  latest_setup_state?: string | null;
  amount_minor?: number | null;
  currency?: string | null;
  next_due_at?: string | null;
  card_brand?: string | null;
  card_last4?: string | null;
  card_exp_month?: number | null;
  card_exp_year?: number | null;
};

export type ClubPaymentSetupQueueFilter = "all" | "active" | "no_arrangement" | "setup_in_progress" | "manual" | "review";

export function clubPaymentSetupQueueStatus(row: ClubPaymentSetupQueueRow) {
  if (!row.arrangement_id) return "no_arrangement";
  if (["pending", "method_authorized", "subscription_pending"].includes(row.latest_setup_state ?? "")) return "setup_in_progress";
  if (row.provider_authority_state === "active" && row.collection_status === "ready") return "active";
  return "review";
}

export function filterClubPaymentSetupQueue(rows: readonly ClubPaymentSetupQueueRow[], query: string, filter: ClubPaymentSetupQueueFilter) {
  const term = query.normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim().toLocaleLowerCase("en-GB");
  return rows.filter(row => {
    const searchText = [row.member_name, row.email, row.membership_name, row.venue].filter(Boolean).join(" ")
      .normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase("en-GB");
    const method = row.expected_method ?? "";
    return (!term || searchText.includes(term))
      && (filter === "all" || clubPaymentSetupQueueStatus(row) === filter || (filter === "manual" && ["cash", "in_gym_card"].includes(method)));
  });
}
