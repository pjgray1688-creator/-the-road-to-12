"use client";
import { useState } from "react";
import { decidePriceMatchRequestFormAction } from "@/app/club/shop/actions";

const money = (minor: number | null) => minor === null ? "Not available" : `£${(minor / 100).toFixed(2)}`;
export function ClubPriceMatchDecision({ organisationId, requestId, competitorTotalMinor, supplierCostMinor }: { organisationId: string; requestId: string; competitorTotalMinor: number; supplierCostMinor: number | null }) {
  const [price, setPrice] = useState((competitorTotalMinor / 100).toFixed(2));
  const priceMinor = /^\d+(?:\.\d{1,2})?$/.test(price) ? Math.round(Number(price) * 100) : null;
  const profit = priceMinor !== null && supplierCostMinor !== null ? priceMinor - supplierCostMinor : null;
  const margin = profit !== null && priceMinor ? `${((profit / priceMinor) * 100).toFixed(1)}%` : "Not available";
  return <form action={decidePriceMatchRequestFormAction} className="club-price-match-decision">
    <input type="hidden" name="organisationId" value={organisationId}/><input type="hidden" name="requestId" value={requestId}/>
    <label>Decision<select name="decision" defaultValue="approve"><option value="approve">Approve at offer price</option><option value="counter">Counteroffer</option><option value="decline">Decline</option></select></label>
    <label>Offer price (£)<input name="price" type="number" min="0.01" step="0.01" value={price} onChange={event => setPrice(event.target.value)}/></label>
    <p>At the proposed price: profit {money(profit)} · margin {margin}.</p>
    <label><input name="competitorAvailable" type="checkbox"/> I verified the identical product and variant are in stock</label>
    <label>Decision explanation<textarea name="explanation" required minLength={2} maxLength={1000}/></label>
    <button className="primary" type="submit">Record decision</button>
  </form>;
}
