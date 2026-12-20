"use client";
import { useEffect, useState, useTransition } from "react";
import type { ClubCommerceProduct } from "@/lib/club-commerce";
import { beginApprovedPriceMatchCheckoutAction, listMemberPriceMatchOffersAction, submitPriceMatchRequestAction } from "@/app/club/shop/actions";

const PRICE_MATCH_COPY = [
  "Found it cheaper elsewhere? Let us know! Wherever possible, we'll try to match the price of an identical product from another retailer.",
  "Simply provide the retailer's name, a link to the product and the total price, including any applicable delivery charges.",
  "Remember, we don't charge for delivery, so we'll compare the total cost of purchasing the product elsewhere.",
  "All price matches are subject to verification, availability and approval. Additional discount codes, promotional offers and vouchers cannot be used on price-matched orders.",
];
type Prefill = { product: ClubCommerceProduct; variants?: ClubCommerceProduct[]; nonce: number };
const variantLabel = (product: ClubCommerceProduct) => Object.entries(product.variantOptions ?? {}).filter(([key, value]) => !["orderUnit", "packQuantity"].includes(key) && typeof value === "string" && value.trim()).map(([, value]) => value).join(" · ");
const productLabel = (product: ClubCommerceProduct) => [product.name, variantLabel(product)].filter(Boolean).join(" · ");

export function ClubPriceMatchRequest({ organisationId, locationId, prefill, onClose }: { organisationId: string; locationId: string; prefill?: Prefill; onClose: () => void }) {
  const [pending, startTransition] = useTransition();
  const [message, setMessage] = useState("");
  const [offers, setOffers] = useState<Array<{ id: string; productName: string; variant: string; priceMinor: number; status: string }>>([]);
  const [selectedProductId, setSelectedProductId] = useState(prefill?.product.id ?? "");
  const [retailerName, setRetailerName] = useState("");
  const [productUrl, setProductUrl] = useState("");
  const [totalPrice, setTotalPrice] = useState("");
  const [additionalInformation, setAdditionalInformation] = useState("");
  const selectedProduct = prefill?.variants?.find(item => item.id === selectedProductId) ?? prefill?.product;
  const submit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault(); setMessage("");
    if (!prefill || !selectedProduct) return;
    startTransition(async () => {
      const result = await submitPriceMatchRequestAction({ organisationId, productId: selectedProduct.id, variant: variantLabel(selectedProduct), retailerName, productUrl, totalPrice, additionalInformation });
      if (!result.ok) { setMessage(result.error); return; }
      setMessage("Request submitted. The Madhouse team will review availability and the total price.");
      setRetailerName(""); setProductUrl(""); setTotalPrice(""); setAdditionalInformation("");
    });
  };
  const checkout = (requestId: string) => startTransition(async () => {
    const result = await beginApprovedPriceMatchCheckoutAction({ organisationId, requestId, locationId, idempotencyKey: crypto.randomUUID() });
    if (result.ok) window.location.assign(result.url); else setMessage(result.error);
  });
  useEffect(() => { let active = true; void listMemberPriceMatchOffersAction(organisationId).then(rows => { if (active) setOffers(rows); }); return () => { active = false; }; }, [organisationId]);
  if (!offers.length && !prefill) return null;
  return <>
    {offers.length ? <section className="member-price-match member-price-match-offers" aria-label="Your approved price matches"><h3>Your price match offers</h3>{offers.map(offer => <div key={offer.id}><strong>{offer.productName}{offer.variant ? ` · ${offer.variant}` : ""}</strong><span> · £{(offer.priceMinor / 100).toFixed(2)}</span><button type="button" disabled={pending || !locationId} onClick={() => checkout(offer.id)}>Buy at this price</button></div>)}</section> : null}
    {prefill ? <div className="modal" role="dialog" aria-modal="true" aria-label={`Request a price match for ${productLabel(prefill.product)}`}><form className="sheet member-price-match-form" onSubmit={submit}>
      <div className="member-price-match-heading"><div><span className="eyebrow">PRICE MATCH</span><h2>Found it cheaper?</h2></div><button type="button" className="secondary" onClick={onClose} aria-label="Close price match">Close</button></div>
      {PRICE_MATCH_COPY.map(copy => <p key={copy}>{copy}</p>)}
      {prefill.variants && prefill.variants.length > 1 ? <label>Product and variant<select required value={selectedProductId} onChange={event => setSelectedProductId(event.target.value)}>{prefill.variants.map(item => <option key={item.id} value={item.id}>{productLabel(item)}</option>)}</select></label> : <p className="member-price-match-selected"><strong>Product</strong><br />{productLabel(selectedProduct ?? prefill.product)}</p>}
      <label>Retailer name<input required value={retailerName} onChange={event => setRetailerName(event.target.value)} maxLength={120} /></label>
      <label>Direct product website link<input required type="url" inputMode="url" value={productUrl} onChange={event => setProductUrl(event.target.value)} placeholder="https://" /></label>
      <label>Total price including delivery (£)<input required type="number" min="0.01" step="0.01" inputMode="decimal" value={totalPrice} onChange={event => setTotalPrice(event.target.value)} /></label>
      <label>Additional information (optional)<textarea value={additionalInformation} onChange={event => setAdditionalInformation(event.target.value)} maxLength={1000} rows={3} /></label>
      <button className="primary" type="submit" disabled={pending}>{pending ? "Submitting…" : "Request a price match"}</button>
      {message ? <p role="status">{message}</p> : null}
    </form></div> : null}
  </>;
}
