"use client";

import Link from "next/link";
import { useState, useTransition } from "react";
import { resolveMadhouseAccountLinkReview } from "@/app/club/members/activation/review-actions";

type Review = { id: string; account_email?: string; account_name?: string; original_email: string; customer_id?: string | null; requested_at: string };
export function ClubMemberLinkRecoveryReviews({ reviews }: { reviews: Review[] }) {
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [pending, startTransition] = useTransition();
  if (!reviews.length) return <p className="muted">No account-link requests need staff review.</p>;
  return <div className="club-table-scroll"><table className="club-data-table"><thead><tr><th>R12 account</th><th>Membership email</th><th>Requested</th><th>Review</th></tr></thead><tbody>{reviews.map(review => <tr key={review.id}>
    <td>{review.account_name || "R12 member"}<small>{review.account_email || "Verified account"}</small></td>
    <td>{review.original_email}</td>
    <td>{new Date(review.requested_at).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" })}</td>
    <td><div className="member-link-review-actions">{review.customer_id ? <Link className="secondary" href={`/club/members/customer/${encodeURIComponent(review.customer_id)}`}>Open member profile</Link> : <Link className="secondary" href="/club/members">Search Members</Link>}<label>Review note<textarea minLength={8} maxLength={500} value={notes[review.id] ?? ""} onChange={event => setNotes(previous => ({ ...previous, [review.id]: event.target.value }))} placeholder="Record how identity was verified and the outcome" /></label><button className="secondary" disabled={pending || (notes[review.id] ?? "").trim().length < 8} onClick={() => startTransition(async () => { const result = await resolveMadhouseAccountLinkReview({ id: review.id, reason: notes[review.id] ?? "" }); if (!result.ok) setErrors(previous => ({ ...previous, [review.id]: result.error })); else setErrors(previous => ({ ...previous, [review.id]: "Review closed and audited." })); })}>Close reviewed request</button>{errors[review.id] ? <small role="status">{errors[review.id]}</small> : null}</div></td>
  </tr>)}</tbody></table></div>;
}
