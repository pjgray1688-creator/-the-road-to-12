"use client";
import { useState, useTransition } from "react";
import { withdrawStoredHealthAnswers } from "@/app/member-hub/documents/actions";

export function WithdrawHealthAnswersButton({ organisationId }: { organisationId: string }) {
  const [pending, startTransition] = useTransition();
  const [message, setMessage] = useState<string>();
  return <div><button type="button" className="secondary" disabled={pending} onClick={() => {
    if (!window.confirm("Delete your stored health screening answers? This will not delete your signed Health and Safety Declaration.")) return;
    startTransition(async () => {
      const result = await withdrawStoredHealthAnswers(organisationId);
      setMessage(result.ok ? "Stored health answers deleted. Your declaration remains recorded." : result.error);
    });
  }}>{pending ? "Deleting…" : "Delete my stored screening answers"}</button>{message ? <p role="status">{message}</p> : null}</div>;
}
