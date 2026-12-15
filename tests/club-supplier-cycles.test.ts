import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { replenishmentQuantity, supplierBatchCycleBucket, supplierCycleFor, supplierCycleOrderDate, supplierDemandCycleBucket } from "@/lib/club-supplier-cycles";

test("replenishment accounts for inbound stock", () => { assert.equal(replenishmentQuantity(3, 5, 10, 0), 7); assert.equal(replenishmentQuantity(3, 5, 10, 3), 0); assert.equal(replenishmentQuantity(6, 5, 10, 0), 0); });
test("incomplete supplier schedule is truthful", () => { assert.match(supplierCycleFor(new Date(), { timezone: "Europe/London" }).message, /timing confirmed after order/); });

test("supplier cycles respect the supplier timezone and cutoff", () => {
  const schedule = { timezone: "Europe/London", cutoffWeekday: 1, cutoffLocalTime: "23:59", orderWeekday: 2, deliveryStartWeekday: 3 };
  const before = supplierCycleFor(new Date("2026-09-07T22:00:00.000Z"), schedule);
  const after = supplierCycleFor(new Date("2026-09-08T00:10:00.000Z"), schedule);
  assert.equal(before.key, "Europe/London:2026-09-08");
  assert.equal(after.key, "Europe/London:2026-09-15");
  assert.match(before.message, /Order by Monday 23:59 · expected Wednesday collection/);
});

test("delivery windows and disabled ordering stay truthful", () => {
  const schedule = { timezone: "Europe/London", cutoffWeekday: 1, cutoffLocalTime: "23:59", orderWeekday: 2, deliveryStartWeekday: 3, deliveryEndWeekday: 4 };
  assert.match(supplierCycleFor(new Date("2026-09-07T20:00:00.000Z"), schedule).message, /Wednesday–Thursday collection/);
  assert.match(supplierCycleFor(new Date(), { ...schedule, orderingActive: false }).message, /timing confirmed after order/);
});

test("Tuesday Active Sports demand is split at noon London time without moving today's prepared batch", () => {
  const schedule = { timezone: "Europe/London", orderingActive: true, cutoffWeekday: 2, cutoffLocalTime: "12:00", orderWeekday: 2 };
  const before = new Date("2026-12-15T08:31:00.000Z");
  const after = new Date("2026-12-15T12:01:00.000Z");
  assert.equal(supplierDemandCycleBucket(before, schedule), "current");
  assert.equal(supplierCycleOrderDate(supplierCycleFor(before, schedule).key), "2026-12-15");
  assert.equal(supplierDemandCycleBucket(after, schedule), "future");
  assert.equal(supplierCycleOrderDate(supplierCycleFor(after, schedule).key), "2026-12-22");
  assert.equal(supplierBatchCycleBucket("2026-12-15", "Europe/London:2026-12-15", after, schedule), "current");
  assert.equal(supplierBatchCycleBucket("2026-12-08", "Europe/London:2026-12-08", after, schedule), "previous");
});

test("supplier ordering forward migration carries costs and appends only unbatched paid demand to a draft cycle", () => {
  const sql = readFileSync(resolve(process.cwd(), "supabase/migrations/2026-12-18-madhouse-supplier-cycle-ordering-operations.sql"), "utf8");
  assert.match(sql, /wholesale_cost_minor/);
  assert.match(sql, /supplied_vat_rate/);
  assert.match(sql, /order_date/);
  assert.match(sql, /b\.status='draft' and c\.status in \('open','prepared'\)/);
  assert.match(sql, /x\.batch_id is null and o\.status in \('paid','fulfilled'\)/);
  assert.match(sql, /quantity_ordered=club_supplier_order_batch_lines\.quantity_ordered\+excluded\.quantity_ordered/);
  assert.match(sql, /pending_customer_lines/);
  assert.match(sql, /supplier_order_reference/);
  assert.match(sql, /club_mark_supplier_ordered_with_reference/);
});

test("supplier ordering page separates today's order, future demand and previous batches", () => {
  const component = readFileSync(resolve(process.cwd(), "components/club-supplier-orders.tsx"), "utf8");
  const action = readFileSync(resolve(process.cwd(), "app/club/shop/supplier-orders/actions.ts"), "utf8");
  assert.match(component, /Current weekly ordering cycle/);
  assert.match(component, /Future cycle demand/);
  assert.match(component, /Previous supplier batches/);
  assert.match(component, /supplier_cost_ex_vat_minor/);
  assert.match(component, /supplier confirmation reference/i);
  assert.match(action, /club_mark_supplier_ordered_with_reference/);
});

test("supplier-cycle migration contains durable cycle and provenance boundaries", () => {
  const sql = readFileSync(resolve(process.cwd(), "supabase/migrations/2026-09-26-club-supplier-cycles.sql"), "utf8");
  assert.match(sql, /create table if not exists public\.club_supplier_order_cycles/);
  assert.match(sql, /create table if not exists public\.club_supplier_replenishment_requirements/);
  assert.match(sql, /club_prepare_supplier_cycle/);
  assert.match(sql, /member_quantity/);
  assert.match(sql, /replenishment_quantity/);
  assert.match(sql, /club_capability_allowed\(p_organisation_id,auth\.uid\(\),'supplier\.orders_manage'\)/);
  assert.match(sql, /insert into public\.club_supplier_order_cycles\(organisation_id,supplier_id,cycle_key,cutoff_at,order_date,delivery_start_date,delivery_end_date,status\)/);
  assert.match(sql, /replenishment_quantity_received/);
  assert.match(sql, /greatest\(bl\.replenishment_quantity-coalesce/);
  assert.doesNotMatch(sql, /club_supplier_cycle_timing\(uuid,timestamptz\)/);
});
