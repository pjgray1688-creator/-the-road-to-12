"use client";
import { useState, useTransition } from "react";
import { startMadhouseTransformationPayPalAction } from "./programme-actions";

export function MadhouseProgrammePayPal({ organisationId }: { organisationId: string }) {
  const [pending, startTransition] = useTransition(); const [message, setMessage] = useState("");
  return <div style={{ margin: "0 0 16px", display: "flex", flexWrap: "wrap", gap: 10, alignItems: "center" }}>
    <button className="secondary" type="button" disabled={pending} onClick={() => startTransition(async () => {
      const result = await startMadhouseTransformationPayPalAction({ organisationId, idempotencyKey: crypto.randomUUID() });
      if (result.ok) window.location.assign(result.url); else setMessage(result.error);
    })}>{pending ? "Opening PayPal…" : "Pay with PayPal · Pay in 3 if eligible"}</button>
    {message ? <span role="status">{message}</span> : null}
  </div>;
}
