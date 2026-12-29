"use client";
import { useEffect, useState, useTransition } from "react";
import type { ClubCommerceProduct } from "@/lib/club-commerce";
import { beginApprovedPriceMatchCheckoutAction, listMemberPriceMatchOffersAction, submitPriceMatchRequestAction } from "@/app/club/shop/actions";

type PriceMatchOffer = { id: string; productName: string; variant: string; priceMinor: number; status: string };
const variantLabel = (product: ClubCommerceProduct) => Object.entries(product.variantOptions ?? {}).filter(([key, value]) => !["orderUnit", "packQuantity"].includes(key) && typeof value === "string" && value.trim()).map(([, value]) => value).join(" · ");
const productLabel = (product: ClubCommerceProduct) => [product.name, variantLabel(product)].filter(Boolean).join(" · ");

export function ClubPriceMatchRequest({ organisationId, locationId, basketProducts, requestOpen, onClose }: { organisationId: string; locationId: string; basketProducts: ClubCommerceProduct[]; requestOpen: boolean; onClose: () => void }) {
  const [pending, startTransition] = useTransition();
  const [message, setMessage] = useState("");
  const [offers, setOffers] = useState<PriceMatchOffer[]>([]);
  const [selectedProductId, setSelectedProductId] = useState("");
  const [retailerName, setRetailerName] = useState("");
  const [productUrl, setProductUrl] = useState("");
  const [totalPrice, setTotalPrice] = useState("");
  const [additionalInformation, setAdditionalInformation] = useState("");
  const selectedProduct = basketProducts.find(item => item.id === selectedProductId) ?? basketProducts[0];
  const submit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault(); setMessage("");
    if (!selectedProduct) return;
    startTransition(async () => {
      const result = await submitPriceMatchRequestAction({ organisationId, productId: selectedProduct.id, retailerName, productUrl, totalPrice, additionalInformation });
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
  if (!offers.length && !requestOpen) return null;
  return <>
    {offers.length ? <section className="member-price-match member-price-match-offers" aria-label="Your approved price matches"><h3>Your approved price matches</h3>{offers.map(offer => <div key={offer.id}><strong>{offer.productName}{offer.variant ? ` · ${offer.variant}` : ""}</strong><span> · £{(offer.priceMinor / 100).toFixed(2)}</span><button type="button" disabled={pending || !locationId} onClick={() => checkout(offer.id)}>Buy at this price</button></div>)}</section> : null}
    {requestOpen ? <div className="modal" role="dialog" aria-modal="true" aria-label="Request a product price match"><form className="sheet member-price-match-form" onSubmit={submit}>
      <div className="member-price-match-heading"><div><h2>Price match request</h2></div><button type="button" className="secondary" onClick={onClose} aria-label="Close price match">Close</button></div>
      <p>Tell us where you found the same item for less. Enter the delivered total; requests are reviewed before approval.</p>
      {basketProducts.length > 1 ? <label>Product and variant<select required value={selectedProduct?.id ?? ""} onChange={event => setSelectedProductId(event.target.value)}>{basketProducts.map(item => <option key={item.id} value={item.id}>{productLabel(item)}</option>)}</select></label> : selectedProduct ? <p className="member-price-match-selected"><strong>Product</strong><br />{productLabel(selectedProduct)}</p> : <p role="alert">Add an eligible product to your basket first.</p>}
      <label>Retailer name<input required value={retailerName} onChange={event => setRetailerName(event.target.value)} maxLength={120} /></label>
      <label>Competing product URL<input required type="url" inputMode="url" value={productUrl} onChange={event => setProductUrl(event.target.value)} placeholder="https://" /></label>
      <label>Total competing price including delivery (£)<input required type="number" min="0.01" step="0.01" inputMode="decimal" value={totalPrice} onChange={event => setTotalPrice(event.target.value)} /></label>
      <label>Additional information (optional)<textarea value={additionalInformation} onChange={event => setAdditionalInformation(event.target.value)} maxLength={1000} rows={3} /></label>
      <p>Approval depends on matching product, availability and the retailer’s delivered price.</p>
      <button className="primary" type="submit" disabled={pending || !selectedProduct}>{pending ? "Submitting…" : "Request a price match"}</button>
      {message ? <p role="status">{message}</p> : null}
    </form></div> : null}
  </>;
}
