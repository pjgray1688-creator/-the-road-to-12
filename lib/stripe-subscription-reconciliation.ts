import {
  StripeMerchantApiError,
  StripeMerchantNetworkError,
  readStripeMerchantConfig,
  stripeMerchantRequest,
  verifyStripeMerchantAccount,
  type StripeMerchantEntity,
} from "./stripe-merchant";

export type StripeSubscriptionAccount = StripeMerchantEntity;
type StripeRef = string | { id: string } | null;
export type StripeSubscriptionRow = {
  id: string; customer: StripeRef; status: string; current_period_start?: number; current_period_end?: number;
  cancel_at_period_end?: boolean; cancel_at?: number | null; canceled_at?: number | null; created?: number;
  latest_invoice?: StripeRef; default_payment_method?: StripeRef;
  items?: { data?: Array<{ id: string; price?: { id: string; currency?: string; unit_amount?: number | null; recurring?: { interval?: string; interval_count?: number }; product?: StripeRef }; quantity?: number }> };
};
export type StripeInvoiceRow = {
  id: string; customer: StripeRef; subscription: StripeRef; payment_intent?: StripeRef; status: string | null;
  paid?: boolean; amount_due?: number; amount_paid?: number; amount_remaining?: number; currency?: string;
  billing_reason?: string | null; period_start?: number; period_end?: number; created?: number;
  status_transitions?: { paid_at?: number | null };
};
export type StripePaymentIntentRow = {
  id: string; customer: StripeRef; invoice?: StripeRef; status: string; amount?: number; amount_received?: number;
  currency?: string; created?: number; latest_charge?: StripeRef; description?: string | null; metadata?: Record<string, string>;
};
export type StripeCustomerRow = { id: string; created?: number; name?: string | null; email?: string | null; phone?: string | null; metadata?: Record<string, string> };
export type StripeChargeRow = { id: string; customer: StripeRef; payment_intent: StripeRef; invoice?: StripeRef; amount: number; amount_refunded?: number; currency: string; paid?: boolean; captured?: boolean; disputed?: boolean; failure_code?: string | null; status?: string; created?: number; balance_transaction?: StripeRef; description?: string | null; metadata?: Record<string, string> };
export type StripeRefundRow = { id: string; charge: StripeRef; payment_intent?: StripeRef; amount: number; currency: string; status: string | null; created?: number; balance_transaction?: StripeRef };
export type StripeDisputeRow = { id: string; charge: StripeRef; payment_intent?: StripeRef; amount: number; currency: string; status: string; created?: number; balance_transactions?: StripeBalanceTransactionRow[] };
export type StripeBalanceTransactionRow = { id: string; source: StripeRef; amount: number; fee: number; net: number; currency: string; status: string; type: string; created: number; reporting_category?: string; payout?: StripeRef };
export type StripePayoutRow = { id: string; amount: number; currency: string; status: string; created?: number; arrival_date?: number | null; failure_code?: string | null; destination?: StripeRef; automatic?: boolean; balance_transaction?: StripeRef };
type StripeList<T> = { data?: T[]; has_more?: boolean };

export type StripePagedRead<T> = { data: T[]; pages: number; complete: boolean };
export type StripeSubscriptionSnapshot = {
  account: StripeSubscriptionAccount;
  subscriptions: StripePagedRead<StripeSubscriptionRow>;
  invoices: StripePagedRead<StripeInvoiceRow>;
  paymentIntents: StripePagedRead<StripePaymentIntentRow>;
  customers: StripePagedRead<StripeCustomerRow>;
  charges: StripePagedRead<StripeChargeRow>;
  refunds: StripePagedRead<StripeRefundRow>;
  disputes: StripePagedRead<StripeDisputeRow>;
  balanceTransactions: StripePagedRead<StripeBalanceTransactionRow>;
  payouts: StripePagedRead<StripePayoutRow>;
  error: { resource: string; status?: number; code?: string; missingPermission?: string; reason: "http" | "network" | "invalid_response" } | null;
};
export type StripeFinancialSnapshot = Pick<StripeSubscriptionSnapshot,
  "account" | "customers" | "paymentIntents" | "charges" | "refunds" | "disputes" | "balanceTransactions" | "payouts" | "error"> & {
    /** Optional enrichment. Payment history remains importable if invoice read
     * permission is unavailable, but no membership coverage is inferred. */
    invoices?: StripePagedRead<StripeInvoiceRow>;
  };
export type StripeCustomerDirectory = { account: StripeMerchantEntity; customers: StripePagedRead<StripeCustomerRow>; error: StripeSubscriptionSnapshot["error"] };

const PAGE_LIMIT = 100;

async function readAll<T>(entity: StripeMerchantEntity, path: string, fetcher: typeof fetch, extraParams: Record<string, string> = {}): Promise<StripePagedRead<T>> {
  const rows: T[] = [];
  let cursor: string | null = null;
  let pages = 0;
  let complete = true;
  do {
    const params = new URLSearchParams({ limit: String(PAGE_LIMIT) });
    for (const [key, value] of Object.entries(extraParams)) params.set(key, value);
    if (path.includes("subscriptions")) params.set("status", "all");
    if (path.includes("subscriptions")) params.append("expand[]", "data.items.data.price");
    if (cursor) params.set("starting_after", cursor);
    const page = await stripeMerchantRequest<StripeList<T>>(entity, `${path}?${params.toString()}`, {}, fetcher);
    if (!Array.isArray(page?.data) || typeof page.has_more !== "boolean") throw new Error("stripe_invalid_list_response");
    rows.push(...page.data);
    pages += 1;
    if (page.has_more && page.data.length === 0) throw new Error("stripe_invalid_cursor_response");
    cursor = page.has_more ? (page.data.at(-1) as { id?: string } | undefined)?.id ?? null : null;
    if (page.has_more && !cursor) throw new Error("stripe_invalid_cursor_response");
  } while (cursor);
  return { data: rows, pages, complete };
}

export type StripeFinancialImportRow = {
  provider_transaction_reference: string;
  provider_customer_reference: string | null;
  provider_status: string;
  event_kind: "payment" | "failed_attempt" | "refund" | "dispute";
  amount_minor: number;
  currency: string;
  provider_created_at: string | null;
  payment_intent_reference: string | null;
  charge_reference: string | null;
  invoice_reference: string | null;
  balance_transaction_reference: string | null;
  payout_reference: string | null;
  gross_minor: number;
  fee_minor: number | null;
  net_minor: number | null;
  settlement_status: string | null;
  settlement_created_at: string | null;
  metadata: Record<string, unknown>;
  membership_coverage_evidence?: {
    invoice_reference: string;
    subscription_reference: string;
    billing_reason: "subscription_cycle";
    coverage_start_at: string;
    coverage_end_at: string;
    amount_minor: number;
    currency: string;
  };
};

/** A Charge is the canonical payment event; its PaymentIntent and invoice are
 * references only. Refunds and disputes are separate signed-value events.
 * Failed PaymentIntents without a Charge are retained once by PI id, so card
 * retries never inflate gross membership income or create a second debt. */
export function prepareStripeFinancialImport(snapshot: StripeFinancialSnapshot) {
  const rows: StripeFinancialImportRow[] = [];
  const chargesByPaymentIntent = new Set(snapshot.charges.data.map(charge => stripeRef(charge.payment_intent)).filter((id): id is string => Boolean(id)));
  const intentsById = new Map(snapshot.paymentIntents.data.map(intent => [intent.id, intent]));
  const chargesById = new Map(snapshot.charges.data.map(charge => [charge.id, charge]));
  const invoicesByIntent = new Map(snapshot.paymentIntents.data.flatMap(intent => {
    const invoice = stripeRef(intent.invoice);
    return invoice ? [[intent.id, invoice] as const] : [];
  }));
  const balanceById = new Map(snapshot.balanceTransactions.data.map(item => [item.id, item]));
  const balanceBySource = new Map<string, StripeBalanceTransactionRow[]>();
  for (const item of snapshot.balanceTransactions.data) {
    const source = stripeRef(item.source);
    if (source) balanceBySource.set(source, [...(balanceBySource.get(source) ?? []), item]);
  }
  const payoutById = new Map(snapshot.payouts.data.map(payout => [payout.id, payout]));
  const invoicesById = new Map((snapshot.invoices?.data ?? []).map(invoice => [invoice.id, invoice]));
  const epoch = (value?: number) => value && Number.isFinite(value) ? new Date(value * 1000).toISOString() : null;
  const balanced = (id: StripeRef | undefined) => {
    const ref = stripeRef(id);
    return ref ? balanceById.get(ref) ?? balanceBySource.get(ref)?.[0] ?? null : null;
  };
  const payoutMetadata = (balance: StripeBalanceTransactionRow | null) => {
    const payoutId = stripeRef(balance?.payout);
    const payout = payoutId ? payoutById.get(payoutId) : null;
    return { payout_status: payout?.status ?? null, payout_amount_minor: payout?.amount ?? null,
      payout_currency: payout?.currency?.toUpperCase() ?? null, payout_arrival_date: epoch(payout?.arrival_date ?? undefined),
      payout_failure_code: payout?.failure_code ?? null };
  };
  for (const charge of snapshot.charges.data) {
    if (!Number.isSafeInteger(charge.amount) || charge.amount <= 0 || !/^[a-z]{3}$/i.test(charge.currency)) continue;
    const pi = stripeRef(charge.payment_intent);
    const intent = pi ? intentsById.get(pi) : undefined;
    const bt = balanced(charge.balance_transaction);
    const refundTotal = Math.max(0, Math.min(charge.amount, charge.amount_refunded ?? 0));
    const isPaid = charge.paid === true && charge.captured !== false;
    const invoiceReference = charge.invoice ? stripeRef(charge.invoice) : pi ? invoicesByIntent.get(pi) ?? null : null;
    const invoice = invoiceReference ? invoicesById.get(invoiceReference) : undefined;
    const invoiceSubscription = stripeRef(invoice?.subscription);
    const invoiceCustomer = stripeRef(invoice?.customer);
    const invoiceCoverage = isPaid && invoice?.paid === true && invoice.status === "paid"
      && invoice.billing_reason === "subscription_cycle" && invoiceSubscription
      && invoiceCustomer === (stripeRef(charge.customer) ?? stripeRef(intent?.customer))
      && invoice.amount_paid === charge.amount && invoice.currency?.toUpperCase() === charge.currency.toUpperCase()
      && Number.isFinite(invoice.period_start) && Number.isFinite(invoice.period_end)
      && invoice.period_end! > invoice.period_start! && refundTotal === 0 && charge.disputed !== true
      ? { invoice_reference: invoice.id, subscription_reference: invoiceSubscription, billing_reason: "subscription_cycle" as const,
        coverage_start_at: epoch(invoice.period_start)!, coverage_end_at: epoch(invoice.period_end)!,
        amount_minor: invoice.amount_paid!, currency: invoice.currency!.toUpperCase() }
      : undefined;
    rows.push({
      provider_transaction_reference: charge.id, provider_customer_reference: stripeRef(charge.customer) ?? stripeRef(intent?.customer),
      provider_status: isPaid ? "succeeded" : charge.failure_code ? "failed" : charge.status ?? "unknown",
      event_kind: isPaid ? "payment" : "failed_attempt",
      amount_minor: charge.amount, currency: charge.currency.toUpperCase(), provider_created_at: epoch(charge.created),
      payment_intent_reference: pi, charge_reference: charge.id,
      invoice_reference: invoiceReference,
      balance_transaction_reference: bt?.id ?? stripeRef(charge.balance_transaction), payout_reference: stripeRef(bt?.payout),
      gross_minor: isPaid ? charge.amount : 0, fee_minor: bt?.fee ?? null, net_minor: bt?.net ?? null,
      settlement_status: bt?.status ?? null, settlement_created_at: epoch(bt?.created),
      metadata: { refunded_minor: refundTotal, disputed: charge.disputed === true, source: "charge",
        stripe_description: charge.description ?? null, payment_intent_description: intent?.description ?? null,
        stripe_metadata: { charge: charge.metadata ?? {}, payment_intent: intent?.metadata ?? {} }, ...payoutMetadata(bt) },
      ...(invoiceCoverage ? { membership_coverage_evidence: invoiceCoverage } : {}),
    });
  }
  for (const intent of snapshot.paymentIntents.data) {
    if (chargesByPaymentIntent.has(intent.id) || !["requires_payment_method", "canceled"].includes(intent.status)
      || !Number.isSafeInteger(intent.amount) || (intent.amount ?? 0) <= 0 || !/^[a-z]{3}$/i.test(intent.currency ?? "")) continue;
    rows.push({ provider_transaction_reference: intent.id, provider_customer_reference: stripeRef(intent.customer),
      provider_status: intent.status === "canceled" ? "canceled" : "failed", event_kind: "failed_attempt",
      amount_minor: intent.amount!, currency: intent.currency!.toUpperCase(), provider_created_at: epoch(intent.created),
      payment_intent_reference: intent.id, charge_reference: null, invoice_reference: stripeRef(intent.invoice),
      balance_transaction_reference: null, payout_reference: null, gross_minor: 0, fee_minor: null, net_minor: null,
      settlement_status: null, settlement_created_at: null, metadata: { source: "payment_intent_without_charge" } });
  }
  for (const refund of snapshot.refunds.data) {
    if (!Number.isSafeInteger(refund.amount) || refund.amount <= 0 || !/^[a-z]{3}$/i.test(refund.currency)) continue;
    const chargeId = stripeRef(refund.charge); const bt = balanced(refund.balance_transaction);
    rows.push({ provider_transaction_reference: refund.id, provider_customer_reference: stripeRef(chargesById.get(chargeId ?? "")?.customer),
      provider_status: refund.status ?? "unknown", event_kind: "refund", amount_minor: refund.amount,
      currency: refund.currency.toUpperCase(), provider_created_at: epoch(refund.created),
      payment_intent_reference: stripeRef(refund.payment_intent), charge_reference: chargeId,
      invoice_reference: null, balance_transaction_reference: bt?.id ?? stripeRef(refund.balance_transaction), payout_reference: stripeRef(bt?.payout),
      gross_minor: -refund.amount, fee_minor: bt?.fee ?? null, net_minor: bt?.net ?? -refund.amount,
      settlement_status: bt?.status ?? null, settlement_created_at: epoch(bt?.created), metadata: { source: "refund", ...payoutMetadata(bt) } });
  }
  for (const dispute of snapshot.disputes.data) {
    if (!Number.isSafeInteger(dispute.amount) || dispute.amount <= 0 || !/^[a-z]{3}$/i.test(dispute.currency)) continue;
    const chargeId = stripeRef(dispute.charge);
    const disputeBalances = [...new Map([...(dispute.balance_transactions ?? []), ...(balanceBySource.get(dispute.id) ?? [])].map(row => [row.id, row])).values()];
    const payoutReferences = [...new Set(disputeBalances.map(row => stripeRef(row.payout)).filter((value): value is string => Boolean(value)))];
    const disputeGross = disputeBalances.length ? disputeBalances.reduce((sum, row) => sum + row.amount, 0) : dispute.status === "lost" ? -dispute.amount : 0;
    const disputeFee = disputeBalances.length ? disputeBalances.reduce((sum, row) => sum + row.fee, 0) : null;
    const disputeNet = disputeBalances.length ? disputeBalances.reduce((sum, row) => sum + row.net, 0) : disputeGross;
    const bt = disputeBalances.at(-1) ?? null;
    rows.push({ provider_transaction_reference: dispute.id, provider_customer_reference: stripeRef(chargesById.get(chargeId ?? "")?.customer),
      provider_status: dispute.status, event_kind: "dispute", amount_minor: dispute.amount,
      currency: dispute.currency.toUpperCase(), provider_created_at: epoch(dispute.created),
      payment_intent_reference: stripeRef(dispute.payment_intent), charge_reference: chargeId,
      invoice_reference: null, balance_transaction_reference: bt?.id ?? null,
      gross_minor: disputeGross, fee_minor: disputeFee,
      net_minor: disputeNet,
      settlement_status: disputeBalances.length ? [...new Set(disputeBalances.map(row => row.status))].join(",") : dispute.status,
      settlement_created_at: epoch(bt?.created), payout_reference: payoutReferences.length === 1 ? payoutReferences[0] : null,
      metadata: { source: "dispute", payout_references: payoutReferences, ...payoutMetadata(bt) } });
  }
  return rows;
}

function safeFailure(resource: string, error: unknown): StripeSubscriptionSnapshot["error"] {
  if (error instanceof StripeMerchantApiError) return { resource, status: error.safe.status, code: error.safe.code, missingPermission: error.safe.missingPermission, reason: "http" };
  if (error instanceof StripeMerchantNetworkError) return { resource, reason: "network" };
  return { resource, reason: "invalid_response" };
}

/** Read-only, account-scoped collection of existing Stripe billing evidence.
 * It never creates, updates, cancels or collects provider resources. */
export async function retrieveStripeSubscriptionSnapshot(
  account: StripeSubscriptionAccount,
  fetcher: typeof fetch = fetch,
): Promise<StripeSubscriptionSnapshot> {
  readStripeMerchantConfig(account);
  await verifyStripeMerchantAccount(account, fetcher);
  async function safeRead<T>(resource: string, path: string) {
    try { return { value: await readAll<T>(account, path, fetcher), error: null }; }
    catch (error) { return { value: null as StripePagedRead<T> | null, error: safeFailure(resource, error) }; }
  }
  const [customers, subscriptions, invoices, paymentIntents, charges, refunds, disputes, balanceTransactions, payouts] = await Promise.all([
    safeRead<StripeCustomerRow>("customers", "/customers"),
    safeRead<StripeSubscriptionRow>("subscriptions", "/subscriptions"),
    safeRead<StripeInvoiceRow>("invoices", "/invoices"),
    safeRead<StripePaymentIntentRow>("payment_intents", "/payment_intents"),
    safeRead<StripeChargeRow>("charges", "/charges"),
    safeRead<StripeRefundRow>("refunds", "/refunds"),
    safeRead<StripeDisputeRow>("disputes", "/disputes"),
    safeRead<StripeBalanceTransactionRow>("balance_transactions", "/balance_transactions"),
    safeRead<StripePayoutRow>("payouts", "/payouts"),
  ]);
  const fallback = <T,>(): StripePagedRead<T> => ({ data: [], pages: 0, complete: false });
  const error = customers.error ?? subscriptions.error ?? invoices.error ?? paymentIntents.error
    ?? charges.error ?? refunds.error ?? disputes.error ?? balanceTransactions.error ?? payouts.error;
  return {
    account,
    customers: customers.value ?? fallback<StripeCustomerRow>(),
    charges: charges.value ?? fallback<StripeChargeRow>(),
    refunds: refunds.value ?? fallback<StripeRefundRow>(),
    disputes: disputes.value ?? fallback<StripeDisputeRow>(),
    balanceTransactions: balanceTransactions.value ?? fallback<StripeBalanceTransactionRow>(),
    payouts: payouts.value ?? fallback<StripePayoutRow>(),
    subscriptions: subscriptions.value ?? fallback<StripeSubscriptionRow>(),
    invoices: invoices.value ?? fallback<StripeInvoiceRow>(),
    paymentIntents: paymentIntents.value ?? fallback<StripePaymentIntentRow>(),
    error,
  };
}

/** Fetch only resources required for the shared Stripe financial import. This
 * avoids requiring subscription or invoice read grants for legacy history. */
export async function retrieveStripeFinancialSnapshot(
  account: StripeMerchantEntity,
  fetcher: typeof fetch = fetch,
): Promise<StripeFinancialSnapshot> {
  readStripeMerchantConfig(account);
  await verifyStripeMerchantAccount(account, fetcher);
  async function safeRead<T>(resource: string, path: string) {
    try { return { value: await readAll<T>(account, path, fetcher), error: null }; }
    catch (error) { return { value: null as StripePagedRead<T> | null, error: safeFailure(resource, error) }; }
  }
  const [customers, paymentIntents, charges, refunds, disputes, balanceTransactions, payouts] = await Promise.all([
    safeRead<StripeCustomerRow>("customers", "/customers"),
    safeRead<StripePaymentIntentRow>("payment_intents", "/payment_intents"),
    safeRead<StripeChargeRow>("charges", "/charges"),
    safeRead<StripeRefundRow>("refunds", "/refunds"),
    safeRead<StripeDisputeRow>("disputes", "/disputes"),
    safeRead<StripeBalanceTransactionRow>("balance_transactions", "/balance_transactions"),
    safeRead<StripePayoutRow>("payouts", "/payouts"),
  ]);
  // Invoice reads enrich exact recurring coverage periods. A missing invoice
  // permission must never block the ordinary finance history import.
  let invoices: StripePagedRead<StripeInvoiceRow> | undefined;
  try { invoices = await readAll<StripeInvoiceRow>(account, "/invoices", fetcher); }
  catch { invoices = undefined; }
  const fallback = <T,>(): StripePagedRead<T> => ({ data: [], pages: 0, complete: false });
  let settledBalanceTransactions = balanceTransactions.value;
  let payoutReadError: StripeSubscriptionSnapshot["error"] = null;
  if (settledBalanceTransactions && payouts.value) {
    const paidPayouts = payouts.value.data.filter(payout => payout.status === "paid" && payout.automatic !== false);
    const payoutTransactions: StripeBalanceTransactionRow[] = [];
    for (let start = 0; start < paidPayouts.length; start += 5) {
      const group = await Promise.all(paidPayouts.slice(start, start + 5).map(async payout => {
        try {
          const page = await readAll<StripeBalanceTransactionRow>(account, "/balance_transactions", fetcher, { payout: payout.id });
          if (!page.complete) throw new Error("stripe_incomplete_payout_settlement_read");
          return { payoutId: payout.id, rows: page.data, error: null };
        } catch (error) { return { payoutId: payout.id, rows: [] as StripeBalanceTransactionRow[], error: safeFailure("payout_balance_transactions", error) }; }
      }));
      for (const result of group) {
        if (result.error) payoutReadError ??= result.error;
        payoutTransactions.push(...result.rows.map(row => ({ ...row, payout: result.payoutId })));
      }
    }
    const byId = new Map(settledBalanceTransactions.data.map(row => [row.id, row]));
    for (const row of payoutTransactions) byId.set(row.id, { ...byId.get(row.id), ...row });
    settledBalanceTransactions = { ...settledBalanceTransactions, data: [...byId.values()] };
  }
  return {
    account,
    customers: customers.value ?? fallback<StripeCustomerRow>(),
    paymentIntents: paymentIntents.value ?? fallback<StripePaymentIntentRow>(),
    charges: charges.value ?? fallback<StripeChargeRow>(),
    refunds: refunds.value ?? fallback<StripeRefundRow>(),
    disputes: disputes.value ?? fallback<StripeDisputeRow>(),
    balanceTransactions: settledBalanceTransactions ?? fallback<StripeBalanceTransactionRow>(),
    payouts: payouts.value ?? fallback<StripePayoutRow>(),
    invoices,
    error: customers.error ?? paymentIntents.error ?? charges.error ?? refunds.error ?? disputes.error ?? balanceTransactions.error ?? payouts.error ?? payoutReadError,
  };
}

/** Read a single dispute and the charge/settlement evidence needed to normalize it.
 * This is used by failed-record retries so a handful of failures does not cause
 * a complete provider-history scan. */
export async function retrieveStripeDisputeFinancialSnapshot(
  account: StripeMerchantEntity, disputeId: string, fetcher: typeof fetch = fetch,
): Promise<StripeFinancialSnapshot> {
  if (!/^d[pu]_[A-Za-z0-9]+$/.test(disputeId)) throw new Error("stripe_dispute_reference_invalid");
  readStripeMerchantConfig(account);
  await verifyStripeMerchantAccount(account, fetcher);
  const dispute = await stripeMerchantRequest<StripeDisputeRow>(account, `/disputes/${encodeURIComponent(disputeId)}`, {}, fetcher);
  const chargeId = stripeRef(dispute.charge);
  const [charge, balance] = await Promise.all([
    chargeId ? stripeMerchantRequest<StripeChargeRow>(account, `/charges/${encodeURIComponent(chargeId)}`, {}, fetcher) : Promise.resolve(null),
    Promise.resolve(dispute.balance_transactions ?? []),
  ]);
  const disputes = { data: [dispute], pages: 1, complete: true };
  const charges = { data: charge ? [charge] : [], pages: charge ? 1 : 0, complete: true };
  const balanceTransactions = { data: balance, pages: balance.length ? 1 : 0, complete: true };
  const empty = { data: [], pages: 0, complete: true };
  return { account, disputes, charges, balanceTransactions, paymentIntents: empty, customers: empty, refunds: empty, payouts: empty, error: null };
}

export async function retrieveStripeCustomerDirectory(account: StripeMerchantEntity, fetcher: typeof fetch = fetch): Promise<StripeCustomerDirectory> {
  readStripeMerchantConfig(account);
  await verifyStripeMerchantAccount(account, fetcher);
  try { return { account, customers: await readAll<StripeCustomerRow>(account, "/customers", fetcher), error: null }; }
  catch (error) { return { account, customers: { data: [], pages: 0, complete: false }, error: safeFailure("customers", error) }; }
}

export function stripeRef(value: StripeRef | undefined): string | null {
  return typeof value === "string" ? value : value?.id ?? null;
}

export function stripeSubscriptionCoveragePeriod(subscription: StripeSubscriptionRow): { start: string | null; end: string | null } {
  const starts = subscription.items?.data?.map(item => (item as typeof item & { current_period_start?: number }).current_period_start).filter((v): v is number => Number.isFinite(v)) ?? [];
  const ends = subscription.items?.data?.map(item => (item as typeof item & { current_period_end?: number }).current_period_end).filter((v): v is number => Number.isFinite(v)) ?? [];
  const start = subscription.current_period_start ?? (starts.length ? Math.min(...starts) : null);
  const end = subscription.current_period_end ?? (ends.length ? Math.max(...ends) : null);
  return { start: start == null ? null : new Date(start * 1000).toISOString(), end: end == null ? null : new Date(end * 1000).toISOString() };
}
