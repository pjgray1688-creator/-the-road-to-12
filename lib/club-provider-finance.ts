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
  report_date_basis?: string | null;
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
  event_kind?: string | null;
  finance_category?: string | null;
  finance_joining_fee_minor?: number | null;
  income_eligible?: boolean | null;
  classification_override?: { category: string; reason: string; updated_at: string } | null;
};

export function goCardlessFinancePeriodDate(row: Pick<ProviderFinanceTransaction, "provider_status" | "charge_date" | "provider_status_updated_at" | "provider_created_at">) {
  // For historical paid membership collections, the verified scheduled
  // charge date is the reporting basis when GoCardless has no status timestamp.
  // Refunds and chargebacks require their own reversal timestamp: never reuse
  // the original collection date for a later reversal.
  if (row.provider_status === "paid_out") {
    return row.provider_status_updated_at?.slice(0, 10) ?? row.charge_date ?? null;
  }
  if (["refunded", "partially_refunded", "charged_back"].includes(row.provider_status)) return row.provider_status_updated_at?.slice(0, 10) ?? null;
  return row.charge_date ?? null;
}

export function goCardlessFinanceDateBasis(row: Pick<ProviderFinanceTransaction, "provider_status" | "charge_date" | "provider_status_updated_at">) {
  if (row.provider_status === "paid_out") return row.provider_status_updated_at ? "provider status date" : row.charge_date ? "scheduled charge date (historical reporting basis)" : "date unavailable";
  if (["refunded", "partially_refunded", "charged_back"].includes(row.provider_status)) return row.provider_status_updated_at ? "provider reversal status date" : "reversal date unavailable";
  return row.charge_date ? "scheduled charge date" : "date unavailable";
}

export function successfulProviderPaymentMinor(
  rows: readonly { status: string; amount_minor: number; currency: string; r12_duplicate?: boolean; event_kind?: string }[] | undefined,
  provider: "stripe" | "gocardless",
) {
  if (!rows || rows.some(row => !Number.isSafeInteger(row.amount_minor) || row.amount_minor < 0 || !/^[A-Z]{3}$/.test(row.currency))) return undefined;
  const success = provider === "stripe" ? rows.filter(row => row.status === "succeeded" && (!row.event_kind || row.event_kind === "payment")) : rows.filter(row => row.status === "paid_out");
  return success.filter(row => row.currency === "GBP" && row.r12_duplicate !== true).reduce((sum, row) => sum + row.amount_minor, 0);
}

export type StripeFinanceCategoryTotal = {
  category: string;
  provider_account_key: string;
  event_kind: string;
  count: number;
  amount_minor: number;
  currency: string;
};

/**
 * Return the receipt projection from the Stripe finance RPC. Unlike
 * counts_by_status, this projection excludes provider events already
 * represented by an R12 receipt and adds authoritative joining and recurring
 * membership receipts that do not exist in the imported provider ledger.
 * Refund rows are deliberately excluded here and handled by the separate
 * dated refund projection.
 */
export function stripeFinanceCategoryReceiptsMinor(
  rows: readonly StripeFinanceCategoryTotal[] | undefined,
  statusRows?: readonly { status: string; event_kind: string; amount_minor: number; currency: string; r12_duplicate?: boolean }[],
) {
  if (!rows || rows.some(row => !row.category || !row.provider_account_key || !row.event_kind
    || !Number.isSafeInteger(row.count) || row.count < 0
    || !Number.isSafeInteger(row.amount_minor) || (row.event_kind === "payment" && row.amount_minor < 0)
    || !/^[A-Z]{3}$/.test(row.currency))) return undefined;
  if (statusRows && (!statusRows.every(row => Number.isSafeInteger(row.amount_minor) && row.amount_minor >= 0 && /^[A-Z]{3}$/.test(row.currency))
    || rows.length === 0 && statusRows.some(row => row.status === "succeeded" && row.event_kind === "payment" && row.currency === "GBP" && row.r12_duplicate !== true && row.amount_minor > 0))) return undefined;
  return rows.filter(row => row.currency === "GBP" && row.event_kind === "payment")
    .reduce((sum, row) => sum + row.amount_minor, 0);
}

/**
 * Refund projection paired with counts_by_finance_category. This includes
 * authoritative R12 membership refunds and deduplicated provider refunds,
 * unlike counts_by_status, which cannot include the R12-only records.
 * Projection refund amounts can be signed, so return a positive refund total.
 */
export function stripeFinanceCategoryRefundsMinor(
  rows: readonly StripeFinanceCategoryTotal[] | undefined,
  statusRows?: readonly { status: string; event_kind: string; amount_minor: number; currency: string; r12_duplicate?: boolean }[],
) {
  if (!rows || rows.some(row => !row.category || !row.provider_account_key || !row.event_kind
    || !Number.isSafeInteger(row.count) || row.count < 0
    || !Number.isSafeInteger(row.amount_minor) || !/^[A-Z]{3}$/.test(row.currency))) return undefined;
  if (statusRows && (!statusRows.every(row => Number.isSafeInteger(row.amount_minor) && row.amount_minor >= 0 && /^[A-Z]{3}$/.test(row.currency))
    || rows.length === 0 && statusRows.some(row => row.status === "succeeded" && row.event_kind === "refund" && row.currency === "GBP" && row.r12_duplicate !== true && row.amount_minor > 0))) return undefined;
  return rows.filter(row => row.currency === "GBP" && row.event_kind === "refund")
    .reduce((sum, row) => sum + Math.abs(row.amount_minor), 0);
}

export function historicalStripeClassification(row: Pick<ProviderFinanceTransaction, "provider_status" | "event_kind" | "finance_category" | "r12_duplicate" | "classification_override">) {
  if (row.r12_duplicate) return "Already recorded in R12";
  if (row.classification_override) return row.classification_override.category;
  if (row.finance_category && !["unclassified", "franchise_unclassified", "franchise_membership_unclassified"].includes(row.finance_category)) return row.finance_category;
  if (row.provider_status === "succeeded" && row.event_kind === "payment") return "provisional_franchise_membership";
  return row.finance_category ?? "unclassified";
}

export function summarizeStripeClassificationOverrides(rows: readonly ProviderFinanceTransaction[] | undefined) {
  if (!rows) return undefined;
  const classified = rows.filter(row => row.event_kind === "payment" && row.provider_status === "succeeded" && row.currency === "GBP" && !row.r12_duplicate && row.classification_override);
  const amount = (row: ProviderFinanceTransaction) => Math.max(0, Number(row.gross_minor ?? row.amount_minor));
  return classified.reduce((summary, row) => {
    const value = amount(row);
    summary.reviewedMinor += value;
    if (row.classification_override?.category !== "franchise_membership") summary.franchiseReductionMinor += value;
    if (row.classification_override?.category === "products_services") summary.productsServicesMinor += value;
    if (row.classification_override?.category === "glow_zone") summary.glowZoneMinor += value;
    if (row.classification_override?.category === "unclassified") summary.unresolvedMinor += value;
    return summary;
  }, { reviewedMinor: 0, franchiseReductionMinor: 0, productsServicesMinor: 0, glowZoneMinor: 0, unresolvedMinor: 0 });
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
