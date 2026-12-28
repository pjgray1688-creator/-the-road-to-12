export type FinanceCategoryRow = {
  category: string;
  sales_minor: number;
  refund_minor: number;
  net_minor: number;
};

export function categoryNetSales(rows: readonly FinanceCategoryRow[] | undefined, excluded: readonly string[] = []) {
  if (!rows) return undefined;
  if (rows.some(row => !Number.isSafeInteger(row.sales_minor) || row.sales_minor < 0
    || !Number.isSafeInteger(row.refund_minor) || row.refund_minor < 0
    || !Number.isSafeInteger(row.net_minor) || row.net_minor !== row.sales_minor - row.refund_minor)) return undefined;
  const omitted = new Set(excluded);
  return rows.filter(row => !omitted.has(row.category)).reduce((sum, row) => sum + row.net_minor, 0);
}

export type ProviderStatusTotal = { status: string; count: number; amount_minor: number; currency: string; r12_duplicate?: boolean };

export function providerStatusTotal(rows: readonly ProviderStatusTotal[] | undefined, status: string, currency = "GBP") {
  if (!rows || rows.some(row => !Number.isSafeInteger(row.count) || row.count < 0
    || !Number.isSafeInteger(row.amount_minor) || row.amount_minor < 0)) return undefined;
  return rows.filter(row => row.status === status && row.currency === currency && row.r12_duplicate !== true)
    .reduce((sum, row) => sum + row.amount_minor, 0);
}

export type CommercePaymentFact = { amount_minor: number; currency?: string; method: string; status: string; stripe_merchant_entity?: string | null };
export function summarizeCommercePayments(rows: readonly CommercePaymentFact[] | undefined) {
  if (!rows || rows.some(row => !Number.isSafeInteger(row.amount_minor) || row.amount_minor < 0
    || !/^[A-Z]{3}$/.test(row.currency ?? "") || !row.method || !row.status)) return undefined;
  const gbp = rows.filter(row => row.currency === "GBP");
  const amountFor = (predicate: (row: CommercePaymentFact) => boolean) => gbp.filter(predicate).reduce((sum,row)=>sum+row.amount_minor,0);
  const paidCashMinor=amountFor(row=>row.status==="paid"&&row.method==="cash");
  const paidStripeMinor=amountFor(row=>row.status==="paid"&&row.method==="card");
  const paidOtherMinor=amountFor(row=>row.status==="paid"&&!['balance','wallet','cash','card'].includes(row.method));
  return {
    receivedMinor: amountFor(row=>row.status==="paid"&&!['balance','wallet'].includes(row.method)),
    paidCashMinor,
    paidStripeMinor,
    paidOtherMinor,
    balanceRedemptionsMinor: amountFor(row=>row.status==="paid"&&['balance','wallet'].includes(row.method)),
    processingMinor: amountFor(row=>row.status==="pending"),
    failedMinor: amountFor(row=>row.status==="failed"),
    cancelledMinor: amountFor(row=>row.status==="cancelled"),
    otherCurrencyCount: rows.filter(row=>row.currency!=="GBP").length,
  };
}

export function sumGbpRefunds(rows: readonly {amount_minor:number;currency?:string}[]|undefined) {
  if (!rows || rows.some(row=>!Number.isSafeInteger(row.amount_minor)||row.amount_minor<0||!/^([A-Z]{3})$/.test(row.currency??""))) return undefined;
  return { amountMinor:rows.filter(row=>row.currency==="GBP").reduce((sum,row)=>sum+row.amount_minor,0),otherCurrencyCount:rows.filter(row=>row.currency!=="GBP").length };
}

export function moneyMinor(amount: number | undefined) {
  return amount === undefined ? "Incomplete" : `£${(amount / 100).toFixed(2)}`;
}

export type FinanceExportRecord = {
  date: string; source: string; reference: string; venue: string; category: string; receivingAccount?: string;
  customer?: string; grossMinor: number; refundMinor?: number; feeMinor?: number; currency: string; status: string;
  providerStatus?: string; reconciliation?: string;
};

export function knownProcessorFeesMinor(input: {
  stripe: readonly { event_kind?: string | null; provider_status?: string | null; r12_duplicate?: boolean; fee_minor?: number | null }[];
  stripeComplete: boolean;
  goCardless: readonly { provider_status?: string | null; r12_duplicate?: boolean; fee_minor?: number | null }[];
  goCardlessComplete: boolean;
  r12Payments: readonly { status: string; method: string; processor_fee_minor?: number | null }[];
  r12Complete: boolean;
}) {
  if (!input.stripeComplete || !input.goCardlessComplete || !input.r12Complete) return undefined;
  const stripe = input.stripe.filter(row => row.event_kind === "payment" && row.provider_status === "succeeded" && row.r12_duplicate !== true);
  const goCardless = input.goCardless.filter(row => row.provider_status === "paid_out" && row.r12_duplicate !== true);
  const r12 = input.r12Payments.filter(row => row.status === "paid" && row.method === "card");
  const fees = [...stripe.map(row => row.fee_minor), ...goCardless.map(row => row.fee_minor), ...r12.map(row => row.processor_fee_minor)];
  if (fees.some(fee => !Number.isSafeInteger(fee) || Number(fee) < 0)) return undefined;
  return fees.reduce<number>((total, fee) => total + Number(fee), 0);
}

export function financeTransactionsCsv(rows: readonly FinanceExportRecord[]) {
  const columns = ["date", "customer", "source", "reference", "venue", "revenue_category", "provider_or_account", "gross_minor", "fees_minor", "refund_minor", "net_minor", "currency", "status", "provider_status", "reconciliation"];
  const escape = (value: unknown) => `"${String(value ?? "").replaceAll('"', '""')}"`;
  return [columns.join(","), ...rows.map(row => {
    const refundMinor = row.refundMinor ?? 0;
    return [row.date,row.customer??"",row.source,row.reference,row.venue,row.category,row.receivingAccount??"",row.grossMinor,row.feeMinor??"",refundMinor,row.grossMinor-refundMinor-(row.feeMinor??0),
      row.currency,row.status,row.providerStatus ?? "",row.reconciliation ?? ""].map(escape).join(",");
  })].join("\n");
}
