import type { GoCardlessAccountKey } from "./gocardless-account-reconciliation";

export type GoCardlessRedirectFlow = {
  id: string;
  redirect_url?: string;
  confirmation_url?: string;
  links?: { mandate?: string; customer?: string; customer_bank_account?: string };
};

export type GoCardlessMandate = { id: string; status: "pending_submission" | "submitted" | "active" | "failed" | "cancelled" | "expired" | "consumed" | "replaced"; links?: { customer?: string } };
export type GoCardlessCustomer = { id: string; email?: string | null; given_name?: string | null; family_name?: string | null };

export type GoCardlessPayment = {
  id: string;
  amount: number;
  currency: string;
  status: string;
  charge_date?: string;
  links?: { mandate?: string; customer?: string };
};

export class GoCardlessRequestError extends Error {
  constructor(message: string, public readonly status: number) { super(message); }
  get retryable() { return this.status === 0 || this.status === 409 || this.status === 429 || this.status >= 500; }
}

function configuration(account?: GoCardlessAccountKey) {
  if (account) {
    const prefix = account === "carlton" ? "GOCARDLESS_CARLTON" : "GOCARDLESS_ROTHERHAM";
    const token = process.env[`${prefix}_ACCESS_TOKEN`]?.trim();
    const environment = process.env[`${prefix}_ENVIRONMENT`]?.trim().toLowerCase();
    if (!token || !["sandbox", "live"].includes(environment ?? "")) throw new Error(`${account} GoCardless account is not configured`);
    return { token, baseUrl: environment === "live" ? "https://api.gocardless.com" : "https://api-sandbox.gocardless.com" };
  }
  const token = process.env.GOCARDLESS_ACCESS_TOKEN;
  const environment = process.env.GOCARDLESS_ENVIRONMENT ?? "sandbox";
  if (!token) throw new Error("Direct Debit setup is not configured");
  if (!['sandbox', 'live'].includes(environment)) throw new Error("GoCardless environment must be sandbox or live");
  return { token, baseUrl: environment === "live" ? "https://api.gocardless.com" : "https://api-sandbox.gocardless.com" };
}

/** Validate credentials and mode before a worker claims any due collections. */
export function assertGoCardlessConfiguration(account?: GoCardlessAccountKey) {
  configuration(account);
}

async function request<T>(path: string, init: RequestInit = {}, fetcher: typeof fetch = fetch, account?: GoCardlessAccountKey): Promise<T> {
  const { token, baseUrl } = configuration(account);
  const response = await fetcher(`${baseUrl}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/json",
      "Content-Type": "application/json",
      "GoCardless-Version": "2015-07-06",
      ...(init.headers ?? {}),
    },
    cache: "no-store",
  });
  const value = await response.json() as T & { error?: { message?: string } };
  if (!response.ok) throw new GoCardlessRequestError(value.error?.message || "GoCardless request failed", response.status);
  return value;
}

export async function retrieveGoCardlessRedirectFlow(id: string, fetcher?: typeof fetch, account?: GoCardlessAccountKey) {
  const value = await request<{ redirect_flows: GoCardlessRedirectFlow }>(`/redirect_flows/${encodeURIComponent(id)}`, {}, fetcher, account);
  return value.redirect_flows;
}

export async function createGoCardlessRedirectFlow(input: { requestId: string; generation: number; sessionToken: string; description: string; successUrl: string }, fetcher?: typeof fetch, account?: GoCardlessAccountKey) {
  const value = await request<{ redirect_flows: GoCardlessRedirectFlow }>("/redirect_flows", {
    method: "POST",
    headers: { "Idempotency-Key": `r12-join-${input.requestId}-mandate-${input.generation}` },
    body: JSON.stringify({ redirect_flows: { description: input.description, session_token: input.sessionToken, success_redirect_url: input.successUrl } }),
  }, fetcher, account);
  return value.redirect_flows;
}

export async function completeGoCardlessRedirectFlow(id: string, sessionToken: string, fetcher?: typeof fetch, account?: GoCardlessAccountKey) {
  const value = await request<{ redirect_flows: GoCardlessRedirectFlow }>(`/redirect_flows/${encodeURIComponent(id)}/actions/complete`, {
    method: "POST", body: JSON.stringify({ data: { session_token: sessionToken } }),
  }, fetcher, account);
  return value.redirect_flows;
}

export async function retrieveGoCardlessMandate(id: string, fetcher?: typeof fetch, account?: GoCardlessAccountKey) {
  const value = await request<{ mandates: GoCardlessMandate }>(`/mandates/${encodeURIComponent(id)}`, {}, fetcher, account);
  return value.mandates;
}

export async function retrieveGoCardlessPayment(id: string, fetcher?: typeof fetch, account?: GoCardlessAccountKey) {
  if (!/^PM[A-Za-z0-9]+$/.test(id)) throw new Error("A verified GoCardless payment reference is required");
  const value = await request<{ payments: GoCardlessPayment }>(`/payments/${encodeURIComponent(id)}`, {}, fetcher, account);
  if (value.payments.id !== id) throw new Error("GoCardless payment retrieval did not match the event");
  return value.payments;
}

export async function retrieveGoCardlessCustomer(id: string, fetcher?: typeof fetch, account?: GoCardlessAccountKey) {
  const value = await request<{ customers: GoCardlessCustomer }>(`/customers/${encodeURIComponent(id)}`, {}, fetcher, account);
  return value.customers;
}

export async function cancelGoCardlessMandate(id: string, fetcher?: typeof fetch, account?: GoCardlessAccountKey) {
  if (!/^MD[A-Za-z0-9_-]+$/.test(id) || !account) throw new Error("A verified GoCardless account and mandate are required");
  const value = await request<{ mandates: GoCardlessMandate }>(`/mandates/${encodeURIComponent(id)}/actions/cancel`, { method: "POST", body: JSON.stringify({ data: {} }) }, fetcher, account);
  if (value.mandates.id !== id || value.mandates.status !== "cancelled") throw new Error("GoCardless did not confirm mandate cancellation");
  return value.mandates;
}

export async function createGoCardlessPayment(input: { obligationId: string; arrangementId: string; mandateId: string; amountMinor: number; currency: string; description: string; chargeDate: string }, fetcher?: typeof fetch, account?: GoCardlessAccountKey) {
  const parsedChargeDate = new Date(`${input.chargeDate}T12:00:00Z`);
  if (!Number.isSafeInteger(input.amountMinor) || input.amountMinor <= 0 || !/^[A-Z]{3}$/.test(input.currency) || !input.mandateId.startsWith("MD")
    || !/^\d{4}-\d{2}-\d{2}$/.test(input.chargeDate) || Number.isNaN(parsedChargeDate.getTime()) || parsedChargeDate.toISOString().slice(0, 10) !== input.chargeDate) {
    throw new Error("Invalid recurring collection request");
  }
  const value = await request<{ payments: GoCardlessPayment }>("/payments", {
    method: "POST",
    headers: { "Idempotency-Key": `r12-membership-${input.obligationId}` },
    body: JSON.stringify({ payments: {
      amount: input.amountMinor,
      currency: input.currency,
      charge_date: input.chargeDate,
      description: input.description.slice(0, 255),
      metadata: { obligation_id: input.obligationId, arrangement_id: input.arrangementId },
      links: { mandate: input.mandateId },
    } }),
  }, fetcher, account);
  return value.payments;
}
