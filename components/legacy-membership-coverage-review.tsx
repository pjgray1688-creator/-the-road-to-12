"use client";

import { useState, useTransition } from "react";
import { allocateLegacyCoverageReviewAction, readLegacyCoverageCandidatesAction } from "@/app/club/payments/legacy-coverage/actions";

export function LegacyMembershipCoverageReview({ organisationId, provider, account, transactionReference, reason }: {
  organisationId: string; provider: "stripe" | "gocardless"; account: "madhouse_franchise" | "madhouse_products_services" | "carlton" | "rotherham";
  transactionReference: string; reason: string;
}) {
  const [pending, startTransition] = useTransition();
  const [candidates, setCandidates] = useState<Awaited<ReturnType<typeof readLegacyCoverageCandidatesAction>> | null>(null);
  const [message, setMessage] = useState("");
  return <div className="club-list">
    <button type="button" className="secondary" disabled={pending} onClick={() => startTransition(async () => {
      setCandidates(await readLegacyCoverageCandidatesAction({ organisationId, provider, account, transactionReference }));
    })}>{pending ? "Checking membership matches…" : "Review matching memberships"}</button>
    {candidates && !candidates.ok ? <p role="alert">{candidates.error}</p> : null}
    {candidates?.ok ? candidates.candidates.length ? candidates.candidates.map((candidate, index) => <article className="club-detail-row" key={candidate.id}>
      <span><strong>{candidate.label}</strong><small>{candidate.status} · current end {candidate.endsAt ? new Date(candidate.endsAt).toLocaleDateString("en-GB") : "not recorded"}</small></span>
      <button type="button" className="secondary" disabled={pending || reason.trim().length < 10} onClick={() => {
        if (!window.confirm("Confirm this exact membership only after checking the member and household payer against the reviewed historical contract?")) return;
        startTransition(async () => {
          const result = await allocateLegacyCoverageReviewAction({ organisationId, provider, account, transactionReference,
            membershipId: candidate.id, reason });
          setMessage(result.ok ? "Verified payment coverage applied and audited." : result.error);
          if (result.ok) setCandidates(null);
        });
      }}>Apply verified payment to this membership</button>
      {index === 0 ? <small>Only candidates returned by the server&apos;s verified identity and contract checks can be selected.</small> : null}
    </article>) : <p role="status">No reviewed membership candidate is available. Resolve identity, billing amount, cadence or provider evidence first.</p> : null}
    {message ? <p role="status">{message}</p> : null}
  </div>;
}

