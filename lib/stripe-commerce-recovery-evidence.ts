export type StripeRecoveryEvidence = {
  actorCanManageFinance: boolean;
  order: { id: string; userId: string; status: string; currency: string };
  attempt: { id: string; userId: string; status: string; amountMinor: number; sessionId: string; accountId: string; paymentIntentId?: string | null; customerId?: string | null };
  accountId: string;
  session: { id: string; status: string; paymentStatus: string; amountMinor: number; currency: string; customerId: string; paymentIntentId: string; metadata: Record<string, string | undefined> };
  intent: { id: string; status: string; amountReceived: number; currency: string; customerId: string; metadata: Record<string, string | undefined>; created: number };
  hasPriorFulfilmentEvidence?: boolean;
};

export type StripeRecoveryDecision = { ok: true; alreadyPaid: boolean; occurredAt: string } | { ok: false; reason: string };

/** Checks provider evidence and local recovery preconditions before the trusted RPC. */
export function validateStripeCommerceRecoveryEvidence(e: StripeRecoveryEvidence): StripeRecoveryDecision {
  if (!e.actorCanManageFinance) return { ok: false, reason: "permission" };
  if (e.order.status === "refunded" || e.attempt.status === "refunded") return { ok: false, reason: "refunded" };
  if (e.hasPriorFulfilmentEvidence) return { ok: false, reason: "prior_fulfilment" };
  if (e.order.userId !== e.attempt.userId || !["pending_payment", "paid", "fulfilled"].includes(e.order.status)
    || !["pending", "paid"].includes(e.attempt.status)) return { ok: false, reason: "order_attempt_mismatch" };
  if (!/^cs_(?:live|test)_[A-Za-z0-9]+$/.test(e.attempt.sessionId)
    || e.session.id !== e.attempt.sessionId || e.session.status !== "complete" || e.session.paymentStatus !== "paid"
    || e.session.metadata.merchant_entity !== "madhouse_products_services"
    || e.session.metadata.payment_attempt_id !== e.attempt.id) return { ok: false, reason: "checkout_evidence" };
  if (!/^acct_[A-Za-z0-9]+$/.test(e.accountId) || e.session.amountMinor !== e.attempt.amountMinor
    || e.attempt.accountId !== e.accountId
    || e.session.currency.toUpperCase() !== e.order.currency.toUpperCase()
    || !/^pi_[A-Za-z0-9]+$/.test(e.session.paymentIntentId)) return { ok: false, reason: "checkout_amount_currency_or_account" };
  if (e.intent.id !== e.session.paymentIntentId || e.intent.status !== "succeeded"
    || e.intent.amountReceived !== e.attempt.amountMinor || e.intent.currency.toUpperCase() !== e.order.currency.toUpperCase()
    || e.intent.customerId !== e.session.customerId || e.intent.metadata.merchant_entity !== "madhouse_products_services"
    || e.intent.metadata.payment_attempt_id !== e.attempt.id
    || (e.attempt.paymentIntentId && e.attempt.paymentIntentId !== e.intent.id)
    || (e.attempt.customerId && e.attempt.customerId !== e.intent.customerId)) return { ok: false, reason: "payment_intent_evidence" };
  if (!Number.isSafeInteger(e.intent.created) || e.intent.created <= 0) return { ok: false, reason: "provider_payment_date" };
  return { ok: true, alreadyPaid: e.attempt.status === "paid" && ["paid", "fulfilled"].includes(e.order.status), occurredAt: new Date(e.intent.created * 1000).toISOString() };
}
