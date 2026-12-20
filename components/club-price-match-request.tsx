"use client";
import { useState, useTransition } from "react";
import type { ClubCommerceProduct } from "@/lib/club-commerce";
import { beginApprovedPriceMatchCheckoutAction, listMemberPriceMatchOffersAction, submitPriceMatchRequestAction } from "@/app/club/shop/actions";

const PRICE_MATCH_COPY = [
  "Let us know! Wherever possible, we'll try to match the price of an identical product from another retailer.",
  "Simply provide the retailer's name, a link to the product and the total price, including any applicable delivery charges.",
  "Remember, we don't charge for delivery, so we'll compare the total cost of purchasing the product elsewhere.",
  "All price matches are subject to verification, availability and approval. Additional discount codes, promotional offers and vouchers cannot be used on price-matched orders.",
];

export function ClubPriceMatchRequest({ organisationId, products, locationId, selectedProductId, selectedVariant }: { organisationId: string; products: ClubCommerceProduct[]; locationId: string; selectedProductId?: string; selectedVariant?: string }) {
  const [pending, startTransition] = useTransition();
  const [message, setMessage] = useState("");
  const [offers, setOffers] = useState<Array<{ id: string; productName: string; variant: string; priceMinor: number; status: string }>>([]);
  const [productId, setProductId] = useState(selectedProductId ?? "");
  const [variant, setVariant] = useState(selectedVariant ?? "");
  const [retailerName, setRetailerName] = useState("");
  const [productUrl, setProductUrl] = useState("");
  const [totalPrice, setTotalPrice] = useState("");
  const [additionalInformation, setAdditionalInformation] = useState("");
  const [offersLoaded, setOffersLoaded] = useState(false);
  const submit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault(); setMessage("");
    startTransition(async () => {
      const result = await submitPriceMatchRequestAction({ organisationId, productId, variant, retailerName, productUrl, totalPrice, additionalInformation });
      if (!result.ok) { setMessage(result.error); return; }
      setMessage("Request submitted. The Madhouse team will review availability and the total price.");
      setProductId(""); setVariant(""); setRetailerName(""); setProductUrl(""); setTotalPrice(""); setAdditionalInformation("");
    });
  };
  const checkout = (requestId: string) => startTransition(async () => {
    const result = await beginApprovedPriceMatchCheckoutAction({ organisationId, requestId, locationId, idempotencyKey: crypto.randomUUID() });
    if (result.ok) window.location.assign(result.url); else setMessage(result.error);
  });
  const loadOffers = () => { if (offersLoaded) return; setOffersLoaded(true); void listMemberPriceMatchOffersAction(organisationId).then(setOffers); };
  return <details className="member-price-match member-price-match-secondary" onToggle={event => { if (event.currentTarget.open) loadOffers(); }}><summary><strong>Found it cheaper?</strong></summary>
    {PRICE_MATCH_COPY.map(copy => <p key={copy}>{copy}</p>)}
    {offers.length ? <section aria-label="Your approved price matches"><h3>Your price match offers</h3>{offers.map(offer => <div key={offer.id}><strong>{offer.productName}{offer.variant ? ` · ${offer.variant}` : ""}</strong><span> · £{(offer.priceMinor / 100).toFixed(2)}</span><button type="button" disabled={pending || !locationId} onClick={() => checkout(offer.id)}>Buy at this price</button></div>)}</section> : null}
    <form onSubmit={submit}>
      <label>Product<select required value={productId} onChange={event => setProductId(event.target.value)}><option value="">Choose a product</option>{products.filter(product => product.active && product.sellPriceMinor > 0).map(product => <option key={product.id} value={product.id}>{product.name}</option>)}</select></label>
      <label>Product variant, where applicable<input value={variant} onChange={event => setVariant(event.target.value)} maxLength={120} placeholder="Size, flavour or other variant" /></label>
      <label>Retailer name<input required value={retailerName} onChange={event => setRetailerName(event.target.value)} maxLength={120} /></label>
      <label>Direct product website link<input required type="url" inputMode="url" value={productUrl} onChange={event => setProductUrl(event.target.value)} placeholder="https://" /></label>
      <label>Total price including delivery (£)<input required type="number" min="0.01" step="0.01" inputMode="decimal" value={totalPrice} onChange={event => setTotalPrice(event.target.value)} /></label>
      <label>Additional information (optional)<textarea value={additionalInformation} onChange={event => setAdditionalInformation(event.target.value)} maxLength={1000} rows={3} /></label>
      <button className="primary" type="submit" disabled={pending || !products.length}>{pending ? "Submitting…" : "Request a price match"}</button>
      {message ? <p role="status">{message}</p> : null}
    </form>
  </details>;
}
