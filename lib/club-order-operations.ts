export type OperationalOrder = {
  status?: unknown;
  financialStatus?: unknown;
  financial_status?: unknown;
  items?: unknown;
  payments?: unknown;
  outstandingMinor?: unknown;
  outstanding_minor?: unknown;
};

type OperationalLine = {
  supplierStatus?: unknown;
  supplier_status?: unknown;
  stockTracked?: unknown;
  stock_tracked?: unknown;
  stockReservationStatus?: unknown;
  stock_reservation_status?: unknown;
};
type OperationalPayment = { status?: unknown; verificationStatus?: unknown; verification_status?: unknown };

function value(camel: unknown, snake: unknown) { return camel ?? snake; }

export function orderFulfilmentStage(order: OperationalOrder) {
  const financial = String(value(order.financialStatus, order.financial_status) ?? order.status ?? "");
  if (financial === "cancelled") return "Cancelled";
  if (financial === "refunded") return "Refunded";
  const lines = (Array.isArray(order.items) ? order.items : []) as OperationalLine[];
  const tracked = lines.filter(line => value(line.supplierStatus, line.supplier_status) || value(line.stockTracked, line.stock_tracked) === true);
  if (!tracked.length) return financial === "fulfilled" ? "Fulfilled" : "New paid order";
  const states = tracked.map(line => String(value(line.supplierStatus, line.supplier_status) ?? ""));
  const done = tracked.filter((line, index) => states[index] === "collected" || value(line.stockReservationStatus, line.stock_reservation_status) === "fulfilled").length;
  const ready = states.filter(state => ["ready_for_collection", "ready_to_dispatch", "dispatched", "delivered"].includes(state)).length;
  const received = states.filter(state => state === "received").length;
  if (done === tracked.length || states.every(state => ["dispatched", "delivered"].includes(state))) return "Fulfilled";
  if (ready === tracked.length) return "Ready for collection or dispatch";
  if (received === tracked.length) return "Ready to prepare";
  if (received || ready || done) return "Partially fulfilled";
  if (states.some(state => state === "awaiting_delivery")) return "Awaiting arrival";
  if (states.some(state => state === "ordered")) return "Ordered from supplier";
  if (states.some(state => state === "outstanding")) return "Awaiting supplier purchasing";
  return "Awaiting fulfilment";
}

/**
 * One shared operational queue rule for the homepage and the staff order list.
 * Unpaid browser checkouts with no staff-verifiable receipt are not collection
 * work; drafts, paid unfulfilled orders, and receipts awaiting staff review are.
 */
export function isActionableOrder(order: OperationalOrder) {
  const status = String(order.status ?? "");
  const financial = String(value(order.financialStatus, order.financial_status) ?? status);
  if (["cancelled", "refunded", "fulfilled"].includes(financial)) return false;
  if (status === "draft") return true;
  const payments = (Array.isArray(order.payments) ? order.payments : []) as OperationalPayment[];
  const needsReceiptReview = payments.some(payment => payment.status === "pending"
    && value(payment.verificationStatus, payment.verification_status) === "awaiting_verification");
  if (needsReceiptReview) return true;
  if (!["paid", "partially_paid"].includes(financial)) return false;
  return orderFulfilmentStage(order) !== "Fulfilled";
}

/** Apparel uses its own fulfilment ledger; only paid, undelivered orders need
 * operational attention. Payment and fulfilment remain separate facts. */
export function isActionableApparelOrder(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const entry = value as Record<string, unknown>;
  const order = entry.order && typeof entry.order === "object" ? entry.order as Record<string, unknown> : {};
  const detail = entry.details && typeof entry.details === "object" ? entry.details as Record<string, unknown> : {};
  const payment = String(order.status ?? "").toLowerCase();
  const fulfilment = String(detail.fulfilment_status ?? "").toLowerCase();
  return payment === "paid" && !["cancelled", "refunded", "delivered"].includes(fulfilment);
}
