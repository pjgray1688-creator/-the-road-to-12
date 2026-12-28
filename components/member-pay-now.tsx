"use client";

import { useState, useTransition } from "react";
import { payMembershipObligationAction } from "@/app/member-hub/payments/actions";

export function MemberPayNow({ organisationId, obligationId }: { organisationId: string; obligationId: string }) {
  const [pending, startTransition] = useTransition(); const [message, setMessage] = useState("");
  function pay() {
    startTransition(async () => {
      setMessage("");
      const result = await payMembershipObligationAction({ organisationId, obligationId, requestId: crypto.randomUUID() });
      if (!result.ok) { setMessage(result.error); return; }
      window.location.assign(result.url);
    });
  }
  return <div><button className="primary" type="button" disabled={pending} onClick={pay}>{pending ? "Preparing secure checkout…" : "Pay now"}</button>{message ? <p role="status">{message}</p> : null}</div>;
}
