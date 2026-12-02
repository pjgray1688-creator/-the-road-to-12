import {
  StripeMerchantApiError,
  StripeMerchantNetworkError,
  readStripeMerchantConfig,
  stripeMerchantRequest,
  verifyStripeMerchantAccount,
  type StripeMerchantEntity,
} from "./stripe-merchant";

export type StripeSubscriptionAccount = Extract<StripeMerchantEntity, "madhouse_franchise">;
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
  currency?: string; created?: number; latest_charge?: StripeRef;
};
export type StripeCustomerRow = { id: string; created?: number; metadata?: Record<string, string> };
type StripeList<T> = { data?: T[]; has_more?: boolean };

export type StripePagedRead<T> = { data: T[]; pages: number; complete: boolean };
export type StripeSubscriptionSnapshot = {
  account: StripeSubscriptionAccount;
  subscriptions: StripePagedRead<StripeSubscriptionRow>;
  invoices: StripePagedRead<StripeInvoiceRow>;
  paymentIntents: StripePagedRead<StripePaymentIntentRow>;
  customers: StripePagedRead<StripeCustomerRow>;
  error: { resource: string; status?: number; code?: string; reason: "http" | "network" | "invalid_response" } | null;
};

const MAX_PAGES_PER_RESOURCE = 20;
const PAGE_LIMIT = 100;

async function readAll<T>(entity: StripeMerchantEntity, path: string, fetcher: typeof fetch): Promise<StripePagedRead<T>> {
  const rows: T[] = [];
  let cursor: string | null = null;
  let pages = 0;
  let complete = true;
  do {
    const params = new URLSearchParams({ limit: String(PAGE_LIMIT) });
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
    if (page.has_more && pages >= MAX_PAGES_PER_RESOURCE) { complete = false; break; }
  } while (cursor);
  return { data: rows, pages, complete };
}

function safeFailure(resource: string, error: unknown): StripeSubscriptionSnapshot["error"] {
  if (error instanceof StripeMerchantApiError) return { resource, status: error.safe.status, code: error.safe.code, reason: "http" };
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
  const [customers, subscriptions, invoices, paymentIntents] = await Promise.all([
    safeRead<StripeCustomerRow>("customers", "/customers"),
    safeRead<StripeSubscriptionRow>("subscriptions", "/subscriptions"),
    safeRead<StripeInvoiceRow>("invoices", "/invoices"),
    safeRead<StripePaymentIntentRow>("payment_intents", "/payment_intents"),
  ]);
  const fallback = <T,>(): StripePagedRead<T> => ({ data: [], pages: 0, complete: false });
  const error = customers.error ?? subscriptions.error ?? invoices.error ?? paymentIntents.error;
  return {
    account,
    customers: customers.value ?? fallback<StripeCustomerRow>(),
    subscriptions: subscriptions.value ?? fallback<StripeSubscriptionRow>(),
    invoices: invoices.value ?? fallback<StripeInvoiceRow>(),
    paymentIntents: paymentIntents.value ?? fallback<StripePaymentIntentRow>(),
    error,
  };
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
