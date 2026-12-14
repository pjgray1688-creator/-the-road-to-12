export type ProviderFinanceTransaction = {
  id: string;
  provider_account_key: string;
  provider_transaction_reference: string;
  provider_status: string;
  amount_minor: number;
  currency: string;
  charge_date?: string | null;
  provider_created_at?: string | null;
  provider_status_updated_at?: string | null;
  reconciliation_state: string;
  membership_id?: string | null;
  arrangement_id?: string | null;
  customer_id?: string | null;
  member_name?: string | null;
  r12_duplicate?: boolean;
  settlement_status?: string | null;
  settlement_created_at?: string | null;
  payout_reference?: string | null;
  gross_minor?: number | null;
  fee_minor?: number | null;
  net_minor?: number | null;
};

export function goCardlessFinancePeriodDate(row: Pick<ProviderFinanceTransaction, "provider_status" | "charge_date" | "provider_status_updated_at" | "provider_created_at">) {
  // charge_date is the scheduled/collection date. Once a record is paid out
  // or refunded, it cannot stand in for the later transaction date.
  if (["paid_out", "refunded", "partially_refunded", "charged_back"].includes(row.provider_status)) {
    return row.provider_status_updated_at?.slice(0, 10) ?? null;
  }
  return row.charge_date ?? null;
}

export function filterProviderFinanceTransactions(
  rows: ProviderFinanceTransaction[],
  search: string,
  status: string,
  account: string,
) {
  const query = search.trim().toLocaleLowerCase("en-GB");
  return rows.filter(row => (!status || row.provider_status === status)
    && (!account || row.provider_account_key === account)
    && (!query || `${row.provider_transaction_reference} ${row.member_name ?? ""}`.toLocaleLowerCase("en-GB").includes(query)));
}

export function providerFinancePage<T>(rows: T[], page: number, pageSize = 25) {
  const pageCount = Math.max(1, Math.ceil(rows.length / pageSize));
  const safePage = Math.max(1, Math.min(pageCount, Math.trunc(page) || 1));
  return { page: safePage, pageCount, rows: rows.slice((safePage - 1) * pageSize, safePage * pageSize) };
}
