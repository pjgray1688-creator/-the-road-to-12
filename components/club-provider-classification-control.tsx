"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { saveHistoricalStripeClassification } from "@/app/club/payments/classification-actions";

type ClassificationCategory = "franchise_membership" | "products_services" | "glow_zone" | "unclassified";
const labels: Record<ClassificationCategory, string> = {
  franchise_membership: "Franchise membership",
  products_services: "Products & Services",
  glow_zone: "Glow Zone",
  unclassified: "Keep unclassified",
};

export function ClubProviderClassificationControl({ organisationId, transactionId, currentCategory, currentReason }: {
  organisationId: string; transactionId: string; currentCategory?: string | null; currentReason?: string | null;
}) {
  const router = useRouter();
  const [category, setCategory] = useState<ClassificationCategory>(currentCategory && currentCategory in labels ? currentCategory as ClassificationCategory : "franchise_membership");
  const [reason, setReason] = useState(currentReason ?? "");
  const [message, setMessage] = useState("");
  const [pending, startTransition] = useTransition();
  return <form className="club-provider-classification" onSubmit={event => {
    event.preventDefault();
    startTransition(async () => {
      const result = await saveHistoricalStripeClassification({ organisationId, providerTransactionId: transactionId, category, reason });
      setMessage(result.ok ? "Classification saved with an audit record." : result.error);
      if (result.ok) router.refresh();
    });
  }}>
    <label>Reviewed category<select value={category} onChange={event => setCategory(event.target.value as ClassificationCategory)}>{Object.entries(labels).map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></label>
    <label>Review note<input value={reason} onChange={event => setReason(event.target.value)} minLength={10} maxLength={500} required placeholder="Evidence used for this decision" /></label>
    <button className="secondary" type="submit" disabled={pending || reason.trim().length < 10}>{pending ? "Saving…" : "Save classification"}</button>
    {message ? <small role="status">{message}</small> : null}
  </form>;
}
