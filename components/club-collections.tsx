"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { collectByCollectionCodeAction, collectSupplierDemandAction, confirmShelfReadyAction, scanShelfReminderAction } from "@/app/club/shop/collections/actions";
import { collectionReadyLabel } from "@/lib/club-collection-display";

export function ClubCollections({ organisationId, collections, locationId, canCollect = false }: { organisationId: string; collections: Array<Record<string, unknown>>; locationId?: string; canCollect?: boolean }) {
  const [pending, startTransition] = useTransition();
  const [message, setMessage] = useState<string>();
  const [code, setCode] = useState("");
  const router = useRouter();
  const venueId = locationId ?? String(collections[0]?.location_id ?? "");
  const submitCollection = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    startTransition(async () => {
      const result = await collectByCollectionCodeAction(organisationId, code, venueId);
      setMessage(result.ok ? "Customer collection recorded." : result.error);
      if (result.ok) { setCode(""); router.refresh(); }
    });
  };
  const submitReminder = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    startTransition(async () => {
      const result = await scanShelfReminderAction(organisationId, code, venueId);
      setMessage(result.ok ? "Reminder queued." : result.error);
      if (result.ok) { setCode(""); router.refresh(); }
    });
  };
  return <section aria-label="Collection shelf">
    <div className="club-catalogue-list">{collections.map(item => <article className="club-catalogue-row" key={String(item.id ?? item.order_id)}>
      <div><strong>{String(item.member_name ?? "Customer identity unavailable")} · {String(item.order_reference ?? item.collection_code ?? "Order reference unavailable")}</strong>
        <small>{String(item.customer_email ?? "Email not recorded")}{item.customer_phone ? ` · ${String(item.customer_phone)}` : ""} · {String(item.collection_location ?? "Venue unavailable")} · ready {collectionReadyLabel(item.ready_at)}</small>
        <span>{String(item.items_summary ?? "Product details not recorded")}</span><small>Collection code · {String(item.collection_code ?? "Unavailable")}</small>
      </div>
      {item.shelf_confirmed_at ? <><span className="muted">On shelf · three-day reminder available</span>{canCollect
        ? <button type="button" className="primary" disabled={pending} onClick={() => startTransition(async () => { const result = await collectSupplierDemandAction(organisationId, String(item.id)); setMessage(result.ok ? "Customer collection recorded." : result.error); if (result.ok) router.refresh(); })}>Mark collected</button>
        : <span className="muted">Collection recording access required</span>}</>
        : <button type="button" className="primary" disabled={pending} onClick={() => startTransition(async () => { const result = await confirmShelfReadyAction(organisationId, String(item.id)); setMessage(result.ok ? "Shelf placement recorded. Member notification queued." : result.error); if (result.ok) router.refresh(); })}>Confirm on shelf</button>}
    </article>)}</div>
    {canCollect ? <div className="card" style={{ marginTop: 16 }}><strong>Confirm customer collection</strong><p className="muted">Scan the customer’s code after handing over the order.</p>
      <form onSubmit={submitCollection}><label>Collection code<input value={code} onChange={event => setCode(event.target.value)} placeholder="Scan or enter COL-…" /></label><button className="secondary" type="submit" disabled={pending || !code.trim() || !venueId}>Confirm collection</button></form>
    </div> : null}
    <div className="card" style={{ marginTop: 16 }}><strong>Shelf reminder scan</strong><p className="muted">Only scan parcels you physically find on the shelf after three days.</p>
      <form onSubmit={submitReminder}><label>Collection code<input value={code} onChange={event => setCode(event.target.value)} placeholder="Scan or enter COL-…" /></label><button className="secondary" type="submit" disabled={pending || !code.trim() || !venueId}>Queue reminder</button></form>
    </div>{message ? <p role="status">{message}</p> : null}
  </section>;
}
