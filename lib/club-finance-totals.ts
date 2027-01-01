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

/**
 * Provider receipts are safe to attribute to a venue only when the provider
 * source supplies a verified venue-scoped projection. Madhouse Stripe is
 * organisation-scoped, so omit it from a venue report instead of assigning it
 * to the selected home gym.
 */
export function attributedProviderReceiptsMinor(input: {
  stripeReceiptsMinor?: number;
  goCardlessReceiptsMinor?: number;
  venueScoped: boolean;
}) {
  const valid = (value: number | undefined) => value !== undefined && Number.isSafeInteger(value) && value >= 0;
  if (!valid(input.goCardlessReceiptsMinor)) return undefined;
  if (input.venueScoped) return input.goCardlessReceiptsMinor;
  if (!valid(input.stripeReceiptsMinor)) return undefined;
  return Number(input.stripeReceiptsMinor) + Number(input.goCardlessReceiptsMinor);
}
