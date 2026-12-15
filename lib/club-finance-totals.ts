/** Total distinct successful customer receipts across imported providers and R12.
 * Provider totals must already exclude only positively recognised R12 duplicates.
 * Balance redemptions and non-GBP records are excluded by the source summaries.
 */
export function recordedCustomerPaymentsMinor(input: {
  providerReceiptsMinor?: number;
  r12ReceiptsMinor?: number;
  membershipCashReceiptsMinor?: number;
}) {
  const values = [input.providerReceiptsMinor, input.r12ReceiptsMinor, input.membershipCashReceiptsMinor ?? 0];
  if (values.some(value => value === undefined || !Number.isSafeInteger(value) || value < 0)) return undefined;
  return values.reduce<number>((sum, value) => sum + Number(value), 0);
}
