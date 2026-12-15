"use client";

import { useState, useTransition } from "react";
import {
  allocateSupplierUnitsAction,
  exportSupplierOrderAction,
  markSupplierOrderedAction,
  prepareSupplierCycleAction,
  receiveSupplierDeliveryAction,
  updateReplenishmentLineAction,
} from "@/app/club/shop/supplier-orders/actions";
import {
  supplierBatchCycleBucket,
  supplierCycleFor,
  supplierCycleOrderDate,
  supplierDemandCycleBucket,
  type SupplierSchedule,
} from "@/lib/club-supplier-cycles";

type Line = Record<string, unknown>;
type BatchDetail = { id: string; detail: Record<string, unknown> | null; receiptLines: Line[] };
type Props = {
  organisationId: string;
  demand: Line[];
  batches: Line[];
  cycleSchedules?: Record<string, SupplierSchedule>;
  cycleAsOf?: string;
  replenishmentLines?: Line[];
  batchDetails?: BatchDetail[];
  canReceive?: boolean;
};

const money = (minor: number) => new Intl.NumberFormat("en-GB", { style: "currency", currency: "GBP" }).format(minor / 100);
const dateLabel = (value: string | undefined) => value ? new Intl.DateTimeFormat("en-GB", { dateStyle: "full", timeZone: "Europe/London" }).format(new Date(`${value}T12:00:00Z`)) : "date not configured";
const numeric = (value: unknown) => typeof value === "number" && Number.isFinite(value) ? value : undefined;
const text = (value: unknown, fallback = "") => typeof value === "string" && value.trim() ? value : fallback;

function unitCostLine(item: Line, quantity: number) {
  const cost = numeric(item.supplier_cost_ex_vat_minor);
  const vat = numeric(item.supplied_vat_rate);
  if (cost === undefined) return "Supplier cost not recorded — confirm cost before ordering";
  const parts = [`${money(cost)} per order unit ex VAT${item.supplier_cost_source ? ` (${String(item.supplier_cost_source)})` : ""}`];
  if (vat !== undefined) {
    parts.push(`${(vat * 100).toFixed(vat * 100 % 1 ? 2 : 0)}% VAT`);
    parts.push(`${money(Math.round(cost * quantity * (1 + vat)))} estimated incl-VAT line cost`);
  }
  parts.push(`${money(cost * quantity)} estimated ex-VAT line cost`);
  return parts.join(" · ");
}

function productGroups(lines: Line[]) {
  const groups = new Map<string, { id: string; name: string; variant: string; size: string; sku: string; barcode: string; pack: string; rows: Line[] }>();
  for (const line of lines) {
    const id = String(line.supplier_product_id ?? "missing");
    const group = groups.get(id) ?? {
      id,
      name: `${text(line.brand) ? `${text(line.brand)} ` : ""}${text(line.product, "Unmapped supplier product")}`,
      variant: text(line.variant),
      size: text(line.size),
      sku: text(line.supplier_sku, "SKU missing"),
      barcode: text(line.barcode, "barcode missing"),
      pack: `${text(line.order_unit, "order unit not recorded")}${numeric(line.pack_quantity) ? ` · pack quantity ${numeric(line.pack_quantity)}` : ""}`,
      rows: [],
    };
    group.rows.push(line);
    groups.set(id, group);
  }
  return [...groups.values()];
}

function SupplierDemandCard({
  supplier,
  lines,
  schedule,
  orderDate,
  current,
  existingBatch,
  organisationId,
  pending,
  run,
}: {
  supplier: { id: string; name: string };
  lines: Line[];
  schedule?: SupplierSchedule;
  orderDate?: string;
  current: boolean;
  existingBatch?: Line;
  organisationId: string;
  pending: boolean;
  run: (action: () => Promise<{ ok: boolean; error?: string; unscheduled?: boolean; batch?: unknown }>, success: string) => void;
}) {
  const groups = productGroups(lines);
  const totalUnits = lines.reduce((total, line) => total + Number(line.quantity_required || 0), 0);
  const knownCost = lines.reduce((total, line) => total + (numeric(line.supplier_cost_ex_vat_minor) ?? 0) * Number(line.quantity_required || 0), 0);
  const incompleteCost = lines.some(line => numeric(line.supplier_cost_ex_vat_minor) === undefined);
  const effectiveDate = orderDate;
  const supplierLabel = current ? "Current weekly order" : schedule ? "Next supplier order" : "Unscheduled consolidated order";
  const lockedBatch = existingBatch && (existingBatch.status !== "draft" || ["ordered", "closed"].includes(String(existingBatch.cycle_status ?? "")));

  return <article className="club-catalogue-row" data-cycle={current ? "current" : "future"}>
    <div>
      <strong>{supplier.name}</strong>
    <small>{supplierLabel}{effectiveDate ? ` · order date ${dateLabel(effectiveDate)}` : " · confirm supplier timing"}{schedule?.cutoffLocalTime ? ` · cutoff ${text(schedule.cutoffLocalTime)}` : ""}</small>
      <small>{lines.length} eligible customer order lines · {totalUnits} units · {knownCost ? `${money(knownCost)} estimated ex VAT` : "supplier cost unavailable"}{incompleteCost ? " · some costs missing" : ""}</small>
      {existingBatch ? <small>Existing cycle batch {text(existingBatch.reference, "reference unavailable")} · {text(existingBatch.status)}{existingBatch.cycle_status ? ` · cycle ${String(existingBatch.cycle_status)}` : ""}. New demand below is not yet attached; prepare again only to add it to the same open draft order.</small> : null}
      {groups.map(group => {
        const quantity = group.rows.reduce((sum, row) => sum + Number(row.quantity_required || 0), 0);
        return <div className="club-detail-row" key={group.id}>
          <span>
            <strong>{group.name}</strong>
            <small>{[group.variant || "variant not recorded", group.size || "size not recorded", group.pack, group.sku, group.barcode].join(" · ")}</small>
            <small>{unitCostLine(group.rows[0], quantity)}</small>
            {group.rows.map(row => <span key={String(row.id)} className="muted">
              {text(row.customer_name, "Customer name unavailable")} · order {text(row.order_reference, "reference missing")} · {text(row.collection_location, "venue unavailable")} · qty {String(row.quantity_required)}
            </span>)}
          </span>
          <strong>{quantity} to order</strong>
        </div>;
      })}
    </div>
    {lockedBatch ? <p role="status">This supplier order is already placed or its weekly cycle is closed. R12 will not create a duplicate order. Arrange any late customer demand directly with the supplier and record it against the existing supplier process.</p> :
      <button type="button" className="primary" disabled={pending} onClick={() => run(
        () => prepareSupplierCycleAction(organisationId, supplier.id),
        existingBatch ? "New eligible customer demand was added to the existing draft cycle order." : "Current cycle order prepared. Review every variant and quantity before placing it with Active Sports.",
      )}>{existingBatch ? "Add new demand to this draft order" : !schedule ? "Prepare consolidated order" : current ? "Prepare this Tuesday order" : "Prepare next Tuesday order"}</button>}
  </article>;
}

export function ClubSupplierOrders({ organisationId, demand, batches, cycleSchedules = {}, cycleAsOf = new Date().toISOString(), replenishmentLines = [], batchDetails = [], canReceive = false }: Props) {
  const [pending, startTransition] = useTransition();
  const [edits, setEdits] = useState<Record<string, { quantity: number; allocations: Array<{ locationId: string; quantity: number }> }>>({});
  const [receipts, setReceipts] = useState<Record<string, Record<string, number>>>({});
  const [allocations, setAllocations] = useState<Record<string, number>>({});
  const [receiptKeys, setReceiptKeys] = useState<Record<string, string>>({});
  const [supplierReferences, setSupplierReferences] = useState<Record<string, string>>(() => Object.fromEntries(batchDetails.map(item => [item.id, text((item.detail?.batch as Line | undefined)?.supplier_order_reference)])));
  const [message, setMessage] = useState("");
  const asOf = new Date(cycleAsOf);
  const supplierById = new Map<string, { id: string; name: string }>();
  for (const item of demand) if (item.supplier_id) supplierById.set(String(item.supplier_id), { id: String(item.supplier_id), name: text(item.supplier, "Supplier") });
  const batchBucket = (batch: Line) => supplierBatchCycleBucket(
    typeof batch.order_date === "string" ? batch.order_date : undefined,
    typeof batch.cycle_key === "string" ? batch.cycle_key : undefined,
    asOf,
    cycleSchedules[String(batch.supplier_id ?? "")],
  );
  const batchesByBucket = (bucket: "current" | "future" | "previous") => batches.filter(batch => batchBucket(batch) === bucket);
  const eligible = demand.filter(item => item.status === "outstanding" && item.batch_id == null && item.fulfilment_type !== "stocked_at_location");
  const demandByBucket = (bucket: "current" | "future") => eligible.filter(item => supplierDemandCycleBucket(asOf, cycleSchedules[String(item.supplier_id ?? "")]) === bucket);
  const currentDemand = demandByBucket("current");
  const futureDemand = demandByBucket("future");
  const unscheduledDemand = eligible.filter(item => supplierDemandCycleBucket(asOf, cycleSchedules[String(item.supplier_id ?? "")]) === "unscheduled");
  const groupsFor = (lines: Line[]) => [...new Map(lines.map(item => [String(item.supplier_id), { id: String(item.supplier_id), name: text(item.supplier, "Supplier") }])).values()];
  const batchForCycle = (supplierId: string, bucket: "current" | "future") => {
    const orderDate = supplierCycleOrderDate(supplierCycleFor(asOf, cycleSchedules[supplierId] ?? { timezone: "Europe/London" }).key);
    return batches.find(batch => String(batch.supplier_id ?? "") === supplierId &&
      ((bucket === "current" && batchBucket(batch) === "current") || (bucket === "future" && batchBucket(batch) === "future" && (!orderDate || batch.order_date === orderDate))));
  };
  const run = (action: () => Promise<{ ok: boolean; error?: string; unscheduled?: boolean; batch?: unknown }>, success: string) => startTransition(async () => {
    const result = await action();
    setMessage(result.ok ? (result.unscheduled ? "Unscheduled supplier order prepared from eligible paid customer demand. Confirm delivery timing directly with the supplier." : success) : (result.error ?? "Supplier operation failed."));
    if (result.ok) window.location.reload();
  });
  const download = (reference: string, csv: string) => {
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
    const anchor = document.createElement("a"); anchor.href = url; anchor.download = `${reference}.csv`; anchor.click(); URL.revokeObjectURL(url);
  };
  const currentBatches = batchesByBucket("current");
  const futureBatches = batchesByBucket("future");
  const previousBatches = batchesByBucket("previous");
  const batchIdsFor = (bucket: "current" | "future" | "previous") => new Set(
    (bucket === "current" ? currentBatches : bucket === "future" ? futureBatches : previousBatches).map(item => String(item.id)),
  );
  const renderBatchDetails = (bucket: "current" | "future" | "previous") => {
    const ids = batchIdsFor(bucket);
    return batchDetails.filter(item => ids.has(item.id)).map(({ id, detail, receiptLines }) => {
      const batch = detail?.batch as Line | undefined;
      const lines = Array.isArray(detail?.lines) ? detail.lines as Line[] : [];
      const supplier = text(detail?.supplier);
      const reference = text(batch?.reference, "Supplier order");
      return <article className="club-catalogue-row" key={`receipt-${id}`}>
        <div><strong>{reference}</strong><small>{supplier} · {text(batch?.status)} · {lines.length} product variants{batch?.supplier_order_reference ? ` · supplier confirmation ${String(batch.supplier_order_reference)}` : ""}</small>
          {lines.map(line => <div className="club-detail-row" key={String(line.id)}>
            <span><strong>{[text(line.brand), text(line.product, "Product"), text(line.variant), text(line.size), text(line.order_unit), numeric(line.pack_quantity) ? `pack ${numeric(line.pack_quantity)}` : ""].filter(Boolean).join(" · ")}</strong>
              <small>SKU {text(line.supplier_sku, "not recorded")} · {String(line.quantity)} ordered · {String(line.received ?? 0)} received</small>
              <small>{unitCostLine(line, Number(line.quantity || 0))}</small>
            </span>
          </div>)}
        </div>
        {canReceive && batch?.status !== "draft" && lines.some(line => Number(line.received) < Number(line.quantity)) ? <>
          <h3>Record delivery</h3>
          {lines.filter(line => Number(line.received) < Number(line.quantity)).map(line => <label key={String(line.id)}>{text(line.product)}{line.variant ? ` · ${String(line.variant)}` : ""}{line.size ? ` · ${String(line.size)}` : ""} · ordered {String(line.quantity)}, received {String(line.received)}
            <input type="number" min={0} max={Number(line.quantity) - Number(line.received)} step={1} value={receipts[id]?.[String(line.id)] ?? 0} onChange={event => setReceipts(curr => ({ ...curr, [id]: { ...curr[id], [String(line.id)]: Number(event.target.value) } }))}/>
          </label>)}
          <button type="button" className="primary" disabled={pending} onClick={() => {
            const receivedLines = lines.map(line => ({ batchLineId: String(line.id), quantityReceived: Number(receipts[id]?.[String(line.id)] ?? 0) })).filter(line => Number.isInteger(line.quantityReceived) && line.quantityReceived > 0);
            if (!receivedLines.length) { setMessage("Enter a received quantity for at least one supplier line."); return; }
            const key = receiptKeys[id] ?? crypto.randomUUID(); setReceiptKeys(curr => ({ ...curr, [id]: key }));
            run(() => receiveSupplierDeliveryAction(organisationId, id, key, receivedLines), "Delivery quantities recorded. Allocate the arrived customer units below.");
          }}>Record partial or full delivery</button>
        </> : null}
        {canReceive && receiptLines.map(receipt => {
          const demands = Array.isArray(receipt.demands) ? receipt.demands as Line[] : [];
          const available = Number(receipt.quantity_received) - Number(receipt.quantity_allocated);
          return <div key={String(receipt.receipt_line_id)} className="club-detail-list"><strong>{text(receipt.product)}{receipt.variant ? ` · ${String(receipt.variant)}` : ""}{receipt.size ? ` · ${String(receipt.size)}` : ""} · {available} arrived units unallocated</strong>
            {demands.filter(item => Number(item.quantity_remaining) > 0).map(item => {
              const key = `${String(receipt.receipt_line_id)}:${String(item.id)}`;
              const max = Math.min(available, Number(item.quantity_remaining));
              return <div key={key} className="club-detail-row"><span>{text(item.customer_name, "Customer identity unavailable")} · {text(item.order_reference)} · {text(item.location, "Venue unavailable")}<small>{String(item.quantity_allocated)} of {String(item.quantity_required)} allocated</small></span>
                <label>Allocate<input type="number" min={0} max={max} value={allocations[key] ?? max} onChange={event => setAllocations(curr => ({ ...curr, [key]: Number(event.target.value) }))}/></label>
                <button type="button" className="secondary" disabled={pending || available < 1} onClick={() => run(() => allocateSupplierUnitsAction(organisationId, String(receipt.receipt_line_id), String(item.id), allocations[key] ?? max), "Customer units allocated.")}>Allocate units</button>
              </div>;
            })}
          </div>;
        })}
        <div className="club-catalogue-list">{batches.filter(item => String(item.id) === id).map(item => <article className="club-catalogue-row" key={String(item.id)}>
          <div><strong>{String(item.reference)}</strong><small>{String(item.supplier)} · {String(item.lines)} lines · {String(item.units)} units · {Number(item.member_units || 0)} member / {Number(item.replenishment_units || 0)} replenishment</small></div>
          <em>{String(item.status)}</em>
          {item.status === "draft" ? <>
            <label>Supplier confirmation reference<input required maxLength={120} value={supplierReferences[id] ?? ""} onChange={event => setSupplierReferences(current => ({ ...current, [id]: event.target.value }))} placeholder="Enter the reference returned by Active Sports"/></label>
            <button type="button" className="primary" disabled={pending || !(supplierReferences[id] ?? "").trim()} onClick={() => run(() => markSupplierOrderedAction(organisationId, String(item.id), supplierReferences[id] ?? ""), "Supplier order marked placed with its confirmation reference.")}>Mark supplier order placed</button>
          </> : null}
          <button type="button" className="secondary" disabled={pending} onClick={() => startTransition(async () => { const result = await exportSupplierOrderAction(organisationId, String(item.id)); if (result.ok && result.reference && result.csv) download(result.reference, result.csv); })}>Export order CSV</button>
        </article>)}</div>
      </article>;
    });
  };

  return <section aria-label="Supplier orders">
    {message ? <p role="status">{message}</p> : null}
    <section aria-labelledby="current-supplier-cycle"><h2 id="current-supplier-cycle">Current weekly ordering cycle</h2>
      <p className="muted">Only paid customer demand that is not already attached to a supplier batch is prepared. Existing batches stay separate so they cannot be ordered twice.</p>
      {currentDemand.length ? <div className="club-catalogue-list">{groupsFor(currentDemand).map(supplier => {
        const lines = currentDemand.filter(item => String(item.supplier_id) === supplier.id);
        const schedule = cycleSchedules[supplier.id];
        const orderDate = supplierCycleOrderDate(supplierCycleFor(asOf, schedule!).key);
        return <SupplierDemandCard key={supplier.id} supplier={supplier} lines={lines} schedule={schedule} orderDate={orderDate} current organisationId={organisationId} existingBatch={batchForCycle(supplier.id, "current")} pending={pending} run={run}/>;
      })}</div> : currentBatches.length ? <p>There is no unbatched demand for today. Review the existing order below before placing it.</p> : <p className="muted">No unbatched demand is currently assigned to today&apos;s supplier cycle.</p>}
      {renderBatchDetails("current")}
    </section>
    {unscheduledDemand.length ? <section aria-labelledby="unscheduled-supplier-demand"><h2 id="unscheduled-supplier-demand">Supplier demand with no configured ordering cycle</h2>
      <p className="muted">These lines are not assigned to a weekly cycle. Confirm the supplier timing before ordering; the prepared batch will remain clearly marked unscheduled.</p>
      {groupsFor(unscheduledDemand).map(supplier => <SupplierDemandCard key={supplier.id} supplier={supplier} lines={unscheduledDemand.filter(item => String(item.supplier_id) === supplier.id)} current={false} existingBatch={batches.find(batch => String(batch.supplier_id) === supplier.id)} organisationId={organisationId} pending={pending} run={run}/>)}
    </section> : null}
    {futureDemand.length || futureBatches.length ? <section aria-labelledby="future-supplier-demand"><h2 id="future-supplier-demand">Future cycle demand</h2>
      <p className="muted">Demand below belongs to a later supplier order cycle. It is not included in today&apos;s order.</p>
      {groupsFor(futureDemand).map(supplier => <SupplierDemandCard key={supplier.id} supplier={supplier} lines={futureDemand.filter(item => String(item.supplier_id) === supplier.id)} schedule={cycleSchedules[supplier.id]} orderDate={supplierCycleOrderDate(supplierCycleFor(asOf, cycleSchedules[supplier.id]!).key)} current={false} existingBatch={batchForCycle(supplier.id, "future")} organisationId={organisationId} pending={pending} run={run}/>)}
      {renderBatchDetails("future")}
    </section> : null}
    {previousBatches.length ? <section aria-labelledby="previous-supplier-batches"><h2 id="previous-supplier-batches">Previous supplier batches</h2>
      <p className="muted">These batches belong to earlier order cycles. Check each batch status; a draft is not evidence that the supplier received the order. Do not prepare a previous cycle again.</p>
      {renderBatchDetails("previous")}
    </section> : null}
    {replenishmentLines.length ? <section><h2>Replenishment quantities</h2><div className="club-catalogue-list">{replenishmentLines.map(line => {
      const id = String(line.id);
      const base = Array.isArray(line.allocations) ? line.allocations as Line[] : [];
      const edit = edits[id] ?? { quantity: Number(line.quantity_ordered), allocations: base.map(allocation => ({ locationId: String(allocation.location_id), quantity: Number(allocation.quantity) })) };
      return <article className="club-catalogue-row" key={id}><div><strong>{String(line.product)}</strong><small>{String(line.supplier)} · {String(line.supplier_sku ?? "SKU missing")}</small></div>
        <label>Final quantity<input type="number" min={1} value={edit.quantity} onChange={event => setEdits({ ...edits, [id]: { ...edit, quantity: Number(event.target.value) } })}/></label>
        <label>Destination quantities<input value={edit.allocations.map(allocation => `${allocation.locationId}:${allocation.quantity}`).join(",")} onChange={event => {
          const next = event.target.value.split(",").map(value => { const [locationId, quantity] = value.split(":"); return { locationId, quantity: Number(quantity) }; }).filter(allocation => allocation.locationId && allocation.quantity > 0);
          setEdits({ ...edits, [id]: { ...edit, allocations: next } });
        }}/></label>
        <button type="button" className="primary" disabled={pending} onClick={() => run(() => updateReplenishmentLineAction(organisationId, id, edit.quantity, edit.allocations), "Replenishment quantity saved.")}>Save quantity</button>
      </article>;
    })}</div></section> : null}
  </section>;
}
