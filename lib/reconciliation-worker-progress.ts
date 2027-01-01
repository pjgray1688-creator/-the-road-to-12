export function resolveMandateOwnedCustomer(paymentCustomerId: string | null, mandateCustomerId: string | null) {
  if (!mandateCustomerId) return { customerId: null, conflict: false };
  if (paymentCustomerId && paymentCustomerId !== mandateCustomerId) return { customerId: null, conflict: true };
  return { customerId: paymentCustomerId ?? mandateCustomerId, conflict: false };
}

export function checkpointPaymentPage(input: { currentCursor: string | null; nextCursor: string | null; hasMore: boolean; paymentFailed: boolean; failureRecorded?: boolean }) {
  // Preserve a page cursor only when a failed payment could not be durably
  // queued for bounded retry. Persisted failures are retried independently, so
  // one poison record cannot block all subsequent provider pages.
  return input.paymentFailed && !input.failureRecorded
    ? { cursor: input.currentCursor, complete: false }
    : { cursor: input.hasMore ? input.nextCursor : null, complete: !input.hasMore };
}
