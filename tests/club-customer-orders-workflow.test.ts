import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { paidSupplierDemand, supplierRequirementLines } from "../lib/club-supplier-workflow";
import { isActionableOrder } from "../lib/club-order-operations";
import { collectionReadyLabel } from "../lib/club-collection-display";

const migration = readFileSync("supabase/migrations/2026-12-02-club-customer-orders-workflow.sql", "utf8");
const supplierMigration = readFileSync("supabase/migrations/2026-09-22-club-supplier-commerce.sql", "utf8");
const page = readFileSync("app/club/orders/page.tsx", "utf8");
const ui = readFileSync("components/club-management-orders.tsx", "utf8");
const supplierUi = readFileSync("components/club-supplier-orders.tsx", "utf8");
const collectionUi = readFileSync("components/club-collections.tsx", "utf8");

test("customer order read model returns linked member or guest identity and order snapshot lines", () => {
  assert.match(migration, /coalesce\(nullif\(btrim\(c\.display_name\),''\),nullif\(btrim\(profile\.display_name\),''\)\)/);
  assert.match(migration, /'customer_type',case when o\.user_id is not null then 'member' else 'guest' end/);
  assert.match(migration, /'supplier_product_name',offer\.name/);
  assert.match(migration, /apparel\.customer_first_name/);
  assert.match(migration, /nullif\(i\.variant_colour,''\)/);
  assert.match(migration, /nullif\(i\.variant_size,''\)/);
  assert.match(migration, /'quantity',i\.quantity/);
  assert.match(migration, /'location_name',l\.name/);
  assert.match(ui, /Customer identity unavailable/);
  assert.match(ui, /Variant details not recorded/);
});

test("supplier consolidation groups exact supplier product variants and exposes paid-order provenance", () => {
  assert.match(supplierMigration, /club_create_supplier_demand_for_order/);
  assert.match(supplierMigration, /on conflict \(order_item_id\) do nothing/);
  assert.match(supplierMigration, /status in \('paid','fulfilled'\)/);
  assert.match(supplierUi, /supplier_product_id/);
  assert.match(supplierUi, /order_reference/);
  assert.match(supplierUi, /customer_name/);
  assert.match(supplierUi, /Prepare consolidated order/);
  assert.match(supplierUi, /demand\.filter\(item=>item\.batch_id\)/);
  assert.match(migration, /d\.status='outstanding' and d\.batch_id is null and o\.status in \('paid','fulfilled'\)/);
  assert.match(migration, /values\(b\.id,line\.supplier_product_id,line\.quantity,line\.quantity,0\)/);
  assert.match(migration, /set batch_id=b\.id/);
});

test("active order queue excludes failed, cancelled and abandoned payment attempts by default", () => {
  assert.match(ui, /isActionableOrder\(order\)/);
  assert.equal(isActionableOrder({status:"paid",financialStatus:"paid",items:[{stockTracked:true,stockReservationStatus:"active"}]}),true);
  assert.equal(isActionableOrder({status:"pending_payment",financialStatus:"pending_payment",payments:[{status:"failed"}]}),false);
  assert.equal(isActionableOrder({status:"pending_payment",financialStatus:"pending_payment",payments:[]}),false);
  assert.equal(isActionableOrder({status:"cancelled",financialStatus:"cancelled"}),false);
  assert.equal(isActionableOrder({status:"paid",financialStatus:"fulfilled",items:[{stockTracked:true,stockReservationStatus:"fulfilled"}]}),false);
  assert.match(ui, /All orders and payment attempts/);
  for (const stage of ["New paid order","Awaiting supplier purchasing","Ordered from supplier","Awaiting arrival","Ready for collection","Partially fulfilled","Fulfilled"]) assert.ok(ui.includes(stage), `missing order stage ${stage}`);
  assert.match(migration, /new\.status in \('cancelled','refunded'\)/);
  assert.match(migration, /status='cancelled',updated_at=now\(\)/);
  assert.match(migration, /club_supplier_demand.*order_id=new\.id/s);
});

test("partial supplier receipts, allocations, shelf readiness and line-level collection remain scoped", () => {
  assert.match(migration, /club_supplier_demand[\s\S]*?batch_id/);
  assert.match(migration, /d\.quantity_received<d\.quantity_required/);
  assert.match(migration, /d\.quantity_allocated<d\.quantity_required/);
  assert.match(migration, /club_capability_allowed\(p_organisation_id,auth\.uid\(\),'commerce\.collections_manage'\)/);
  assert.match(migration, /club_location_authorized\(p_organisation_id,d\.collection_location_id\)/);
  assert.match(collectionUi, /Mark collected/);
});

test("manual orders stay functional behind an explicit create action", () => {
  assert.match(ui, /createOrderOpen/);
  assert.match(ui, /createOrderOpen\?\s*</);
  assert.match(ui, /createManagementOrderAction/);
});

test("collection screen uses a readable UK timestamp, avoids invalid-date text, and refreshes after state changes", () => {
  assert.equal(collectionReadyLabel(undefined), "Awaiting shelf placement");
  assert.equal(collectionReadyLabel("not-a-date"), "Time unavailable");
  assert.equal(collectionReadyLabel("2026-12-29T12:00:00Z"), "29 Dec 2026, 12:00");
  assert.match(collectionUi, /useRouter/);
  assert.match(collectionUi, /router\.refresh\(\)/);
  assert.doesNotMatch(collectionUi, /· \$\{String\(item\.collection_location/);
});

test("realistic ABE customer orders consolidate by exact supplier variant only after payment", () => {
  const supplierProducts = new Set(["abe-blue-30", "abe-fruit-30", "abe-orange-30"]);
  const fixture = [
    { id: "ORD-10421", status: "paid", items: [{ id: "line-1", productId: "abe-blue-30", quantity: 1 }] },
    { id: "ORD-10422", status: "paid", items: [{ id: "line-2", productId: "abe-blue-30", quantity: 2 }, { id: "line-3", productId: "abe-fruit-30", quantity: 2 }] },
    { id: "ORD-10423", status: "paid", items: [{ id: "line-4", productId: "abe-orange-30", quantity: 4 }] },
    { id: "ORD-10424", status: "cancelled", items: [{ id: "line-5", productId: "abe-blue-30", quantity: 9 }] },
    { id: "ORD-10425", status: "pending_payment", items: [{ id: "line-6", productId: "abe-fruit-30", quantity: 8 }] },
  ];
  const committed = fixture.flatMap(order => paidSupplierDemand(order as unknown as Parameters<typeof paidSupplierDemand>[0], order.status === "paid", supplierProducts));
  const grouped = supplierRequirementLines({ supplierId: "applied-nutrition", replenishment: [], committed: committed.map(line => ({ supplierVariantKey: line.productId, quantity: line.quantity })) });
  assert.deepEqual(grouped.map(line => [line.supplierVariantKey,line.totalRequired]), [["abe-blue-30",3],["abe-fruit-30",2],["abe-orange-30",4]]);
  assert.equal(committed.some(line=>line.orderId==="ORD-10424"||line.orderId==="ORD-10425"),false);
});
