import test from "node:test";
import assert from "node:assert/strict";
import { isActionableOrder, orderFulfilmentStage } from "@/lib/club-order-operations";

test("operational order queue includes paid fulfilment and staff receipt work, not abandoned or terminal checkouts", () => {
  assert.equal(isActionableOrder({ status: "paid", financialStatus: "paid", items: [{ stockTracked: true, stockReservationStatus: "active" }] }), true);
  assert.equal(isActionableOrder({ status: "pending_payment", financial_status: "pending_payment", payments: [] }), false);
  assert.equal(isActionableOrder({ status: "pending_payment", financial_status: "pending_payment", payments: [{ status: "pending", verification_status: "awaiting_verification" }] }), true);
  assert.equal(isActionableOrder({ status: "cancelled", financial_status: "cancelled", outstanding_minor: 0 }), false);
  assert.equal(isActionableOrder({ status: "refunded", financial_status: "refunded" }), false);
  assert.equal(isActionableOrder({ status: "fulfilled", financial_status: "fulfilled", items: [{ stock_tracked: true, stock_reservation_status: "fulfilled" }] }), false);
});

test("fulfilment status remains distinct from payment status for collection and dispatch", () => {
  assert.equal(orderFulfilmentStage({ financialStatus: "paid", items: [{ supplierStatus: "ready_to_dispatch" }] }), "Ready for collection or dispatch");
  assert.equal(orderFulfilmentStage({ financialStatus: "paid", items: [{ stockTracked: true, stockReservationStatus: "fulfilled" }] }), "Fulfilled");
  assert.equal(orderFulfilmentStage({ financialStatus: "pending_payment", items: [{ stockTracked: true }] }), "Awaiting fulfilment");
});
