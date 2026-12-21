export type MembershipCoverageProvider = "stripe" | "gocardless";
export type MembershipCoverageCandidate = {
  membershipId: string;
  customerId: string;
  billing: "recurring" | "one_off" | "fixed_term" | string;
  lifetime: boolean;
  status: string;
  verifiedRecurringAmountMinor: number | null;
  verifiedCurrency: string;
  verifiedFrequency: "weekly" | "fortnightly" | "monthly" | "quarterly" | "annual" | "other" | null;
  verifiedIdentity: boolean;
  verifiedBilling: boolean;
  directHolderMatch: boolean;
  responsiblePayerMatch: boolean;
};

export type MembershipCoverageEvidence = {
  provider: MembershipCoverageProvider;
  accountKey: string;
  providerStatus: string;
  eventKind?: string | null;
  duplicate?: boolean;
  amountMinor: number;
  currency: string;
  verifiedCustomer: boolean;
  verifiedRecurringPurpose: boolean;
  periodStart: string | null;
  periodEnd: string | null;
  refundedOrDisputed?: boolean;
};

export type MembershipCoverageDecision =
  | { eligible: true; membershipId: string; periodStart: string; periodEnd: string; amountMinor: number }
  | { eligible: false; reason: string; candidateMembershipIds: string[] };

const dateOnly = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value);

/** Reproduces the server billing-period rule for imported GoCardless charges.
 * Dates are provider scheduled charge dates, not created or paid-out dates. */
export function nextMembershipBillingDate(startDate: string, frequency: MembershipCoverageCandidate["verifiedFrequency"]): string | null {
  if (!dateOnly(startDate) || !frequency) return null;
  const start = new Date(`${startDate}T12:00:00.000Z`);
  if (!Number.isFinite(start.getTime()) || start.toISOString().slice(0, 10) !== startDate) return null;
  if (frequency === "weekly" || frequency === "fortnightly") {
    start.setUTCDate(start.getUTCDate() + (frequency === "weekly" ? 7 : 14));
  } else if (frequency === "monthly" || frequency === "quarterly") {
    const months = frequency === "monthly" ? 1 : 3;
    const day = start.getUTCDate();
    const targetMonth = start.getUTCMonth() + months;
    const targetYear = start.getUTCFullYear() + Math.floor(targetMonth / 12);
    const month = targetMonth % 12;
    const lastDay = new Date(Date.UTC(targetYear, month + 1, 0)).getUTCDate();
    start.setUTCFullYear(targetYear, month, Math.min(day, lastDay));
  } else if (frequency === "annual") {
    const month = start.getUTCMonth();
    const day = start.getUTCDate();
    const lastDay = new Date(Date.UTC(start.getUTCFullYear() + 1, month + 1, 0)).getUTCDate();
    start.setUTCFullYear(start.getUTCFullYear() + 1, month, Math.min(day, lastDay));
  } else return null;
  return start.toISOString().slice(0, 10);
}

export function decideMembershipPaymentCoverage(
  evidence: MembershipCoverageEvidence,
  candidates: MembershipCoverageCandidate[],
  selectedMembershipId?: string,
): MembershipCoverageDecision {
  const fail = (reason: string, rows = candidates) => ({
    eligible: false as const,
    reason,
    candidateMembershipIds: [...new Set(rows.map(row => row.membershipId))],
  });
  if (evidence.provider === "stripe") {
    if (evidence.accountKey !== "madhouse_franchise" && evidence.accountKey !== "madhouse_products_services") return fail("unsupported_merchant");
    if (evidence.eventKind !== "payment" || evidence.providerStatus !== "succeeded" || evidence.duplicate) return fail("not_a_unique_successful_payment");
  } else {
    if (evidence.accountKey !== "carlton" && evidence.accountKey !== "rotherham") return fail("unsupported_provider_account");
    if (evidence.providerStatus !== "paid_out") return fail("not_paid_out");
  }
  if (evidence.refundedOrDisputed) return fail("refunded_or_disputed");
  if (!Number.isSafeInteger(evidence.amountMinor) || evidence.amountMinor <= 0 || evidence.currency !== "GBP") return fail("invalid_amount_or_currency");
  if (!evidence.verifiedCustomer) return fail("provider_customer_not_verified");
  if (!evidence.verifiedRecurringPurpose) return fail("recurring_membership_purpose_not_verified");
  if (!evidence.periodStart || !evidence.periodEnd || Date.parse(evidence.periodEnd) <= Date.parse(evidence.periodStart)) return fail("billing_period_not_verified");

  const exact = candidates.filter(row => row.directHolderMatch || row.responsiblePayerMatch);
  const contractMatched = exact.filter(row => row.verifiedIdentity && row.verifiedBilling
    && row.billing === "recurring" && !row.lifetime && ["active", "expired"].includes(row.status)
    && row.verifiedRecurringAmountMinor === evidence.amountMinor && row.verifiedCurrency === evidence.currency
    && row.verifiedFrequency !== null && row.verifiedFrequency !== "other");
  const selected = selectedMembershipId ? contractMatched.filter(row => row.membershipId === selectedMembershipId) : contractMatched;
  if (selected.length === 0) {
    if (exact.length > 1) return fail("multiple_memberships_need_manager_match", exact);
    if (exact.length === 1 && (!exact[0].verifiedIdentity || !exact[0].verifiedBilling)) return fail("membership_identity_or_billing_evidence_not_verified", exact);
    if (exact.length === 1 && (exact[0].billing !== "recurring" || exact[0].lifetime)) return fail("not_a_recurring_membership", exact);
    if (exact.length === 1 && exact[0].verifiedRecurringAmountMinor !== evidence.amountMinor) return fail("historical_agreed_amount_mismatch", exact);
    return fail("no_verified_membership_match", exact);
  }
  if (selected.length !== 1) return fail("multiple_memberships_need_manager_match", selected);
  const row = selected[0];
  if (!selectedMembershipId && contractMatched.length !== 1) return fail("multiple_memberships_need_manager_match", contractMatched);
  return { eligible: true, membershipId: row.membershipId, periodStart: evidence.periodStart,
    periodEnd: evidence.periodEnd, amountMinor: evidence.amountMinor };
}

/** Never shorten validity when an older payment is imported after a later
 * payment or a separately reviewed manual correction. */
export function paidThroughAfter(existingEnd: string | null, verifiedPeriodEnd: string): string {
  if (!existingEnd) return verifiedPeriodEnd;
  return Date.parse(existingEnd) >= Date.parse(verifiedPeriodEnd) ? existingEnd : verifiedPeriodEnd;
}
