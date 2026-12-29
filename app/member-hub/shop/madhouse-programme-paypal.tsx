"use client";
import { useState, useTransition } from "react";
import { requestMadhouseTransformationPayPalAction } from "./programme-actions";

export function MadhouseProgrammePayPal({ organisationId }: { organisationId: string }) {
  const [pending, startTransition] = useTransition(); const [message, setMessage] = useState(""); const [reference, setReference] = useState("");
  return <div style={{ margin: "0 0 16px", display: "flex", flexWrap: "wrap", gap: 10, alignItems: "center" }}>
    <button className="secondary" type="button" disabled={pending || Boolean(reference)} onClick={() => startTransition(async () => {
      const result = await requestMadhouseTransformationPayPalAction({ organisationId, idempotencyKey: crypto.randomUUID() });
      if (result.ok) { setReference(result.reference); setMessage("Your request is recorded. Keenan will contact you with a PayPal payment link, subject to PayPal approval. No payment has been taken yet."); }
      else setMessage(result.error);
    })}>{pending ? "Saving request…" : reference ? "PayPal request recorded" : "Request PayPal Pay in 3 link"}</button>
    {message ? <span role="status">{message}{reference ? ` Reference: ${reference}` : ""}</span> : null}
  </div>;
}
