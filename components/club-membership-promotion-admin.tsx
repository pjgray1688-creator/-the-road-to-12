"use client";

import { useState, useTransition } from "react";
import { saveMembershipPromotionAction } from "@/app/club/memberships/actions";

type Offer = { product_id: string; product_name: string; price_minor: number; first_period_minor: number | null; starts_at: string | null; ends_at: string | null; goodie_bag_until: string | null; active: boolean };
const dateField = (value: string | null, fallback: string) => (value ?? fallback).slice(0, 16);

export function ClubMembershipPromotionAdmin({ organisationId, offers }: { organisationId: string; offers: Offer[] }) {
  const [pending, startTransition] = useTransition();
  const [result, setResult] = useState<Record<string, string>>({});
  return <div className="club-profile-grid">
    {offers.map(offer => <form className="club-membership-row club-membership-promotion-form" key={offer.product_id} action={form => {
      const name = offer.product_name;
      const firstPeriod = String(form.get("firstPeriod") ?? "");
      const startsAt = String(form.get("startsAt") ?? "");
      const endsAt = String(form.get("endsAt") ?? "");
      const goodieBagUntil = String(form.get("goodieBagUntil") ?? "");
      const active = form.get("active") === "on";
      startTransition(async () => {
        const saved = await saveMembershipPromotionAction({ organisationId, productId: offer.product_id, firstPeriod, startsAt, endsAt, goodieBagUntil, active });
        setResult(current => ({ ...current, [offer.product_id]: saved.ok ? "Offer terms saved." : saved.error }));
      });
    }}>
      <div><strong>{offer.product_name}</strong><small>Standard ongoing price £{(offer.price_minor / 100).toFixed(2)}/month · Joining fee waived during offer</small></div>
      <label>Offer first month (£)<input name="firstPeriod" inputMode="decimal" defaultValue={offer.first_period_minor == null ? offer.product_name === "Couples Membership" ? "29.99" : "14.99" : (offer.first_period_minor / 100).toFixed(2)} required /></label>
      <label>Offer starts (London time)<input name="startsAt" type="datetime-local" defaultValue={dateField(offer.starts_at, "2026-12-25T00:00")} required /></label>
      <label>Offer ends (London time, exclusive)<input name="endsAt" type="datetime-local" defaultValue={dateField(offer.ends_at, "2027-02-01T00:00")} required /></label>
      <label>Free goodie bag ends (London time, exclusive)<input name="goodieBagUntil" type="datetime-local" defaultValue={dateField(offer.goodie_bag_until, "2027-01-01T00:00")} required /></label>
      <label className="club-membership-promotion-active"><input name="active" type="checkbox" defaultChecked={offer.active} />Offer configured</label>
      <button className="secondary" disabled={pending}>{pending ? "Saving…" : "Save offer terms"}</button>
      {result[offer.product_id] ? <small role="status">{result[offer.product_id]}</small> : null}
    </form>)}
  </div>;
}
