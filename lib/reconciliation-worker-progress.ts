export function resolveMandateOwnedCustomer(paymentCustomerId: string | null, mandateCustomerId: string | null) {
  if (!mandateCustomerId) return { customerId: null, conflict: false };
  if (paymentCustomerId && paymentCustomerId !== mandateCustomerId) return { customerId: null, conflict: true };
  return { customerId: paymentCustomerId ?? mandateCustomerId, conflict: false };
}

export function checkpointPaymentPage(input: { currentCursor: string | null; nextCursor: string | null; hasMore: boolean; paymentFailed: boolean }) {
  return input.paymentFailed
    ? { cursor: input.currentCursor, complete: false }
    : { cursor: input.hasMore ? input.nextCursor : null, complete: !input.hasMore };
}
