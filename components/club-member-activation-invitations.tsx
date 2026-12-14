"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { sendMadhouseMemberInvitationsAction } from "@/app/club/members/activation/actions";

type InvitationRow = { id: string; display_name: string; masked_email: string; eligibility: string; state: string; invite_expires_at?: string | null; sendable: boolean };
type Preview = { members?: InvitationRow[]; eligible_count?: number; counts?: Record<string, number> };
const label: Record<string, string> = {
  eligible: "Ready to invite", already_linked: "Already linked", missing_email: "Email missing", invalid_email: "Invalid email",
  shared_or_placeholder: "Shared or placeholder email", shared_or_ambiguous_email: "Shared or ambiguous email", account_link_conflict: "Account linked elsewhere",
  queued: "Pending delivery", sent: "Invitation sent", completed: "Completed", expired: "Expired",
  failed: "Failed — can retry", exception: "Staff verification needed", revoked: "Revoked",
};

export function ClubMemberActivationInvitations({ organisationId, preview, deliveryReady }: { organisationId: string; preview: Preview; deliveryReady: boolean }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [message, setMessage] = useState<string>();
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("all");
  const rows = preview.members ?? [];
  const sendable = rows.filter(row => row.sendable);
  const duplicateCount = (preview.counts?.shared_or_ambiguous_email ?? 0) + (preview.counts?.shared_or_placeholder ?? 0);
  const excludedCount = Math.max(0, rows.length - sendable.length);
  const unlinkedCount = Math.max(0, rows.length - (preview.counts?.already_linked ?? 0));
  const visibleRows = rows.filter(row => {
    const query = search.trim().toLocaleLowerCase("en-GB");
    const matchesSearch = !query || `${row.display_name} ${row.masked_email} ${label[row.state] ?? row.state} ${row.eligibility}`.toLocaleLowerCase("en-GB").includes(query);
    const matchesFilter = filter === "all" || (filter === "eligible" ? row.sendable : filter === "email" ? ["missing_email", "invalid_email", "shared_or_placeholder", "shared_or_ambiguous_email"].includes(row.eligibility) || ["missing_email", "invalid_email", "shared_or_placeholder", "shared_or_ambiguous_email"].includes(row.state) : filter === "verification" ? ["exception", "account_link_conflict"].includes(row.state) || ["exception", "account_link_conflict"].includes(row.eligibility) : !row.sendable);
    return matchesSearch && matchesFilter;
  });

  const send = () => {
    if (!sendable.length || !deliveryReady) return;
    const approved = window.confirm(`Queue up to ${sendable.length} secure R12 activation invitations for currently eligible Active Madhouse members?\n\nThey will retain their existing membership. No payment, new membership or door access will be created.`);
    if (!approved) return;
    setMessage(undefined);
    startTransition(async () => {
      const result = await sendMadhouseMemberInvitationsAction({ organisationId, customerIds: sendable.map(row => row.id) });
      if (!result.ok) { setMessage(result.error); return; }
      setMessage(`${result.queued} invitation${result.queued === 1 ? "" : "s"} queued. ${result.skipped} member${result.skipped === 1 ? " was" : "s were"} skipped because eligibility changed or an invitation is already active.`);
      router.refresh();
    });
  };

  return <section className="madhouse-invitation-preview" aria-label="Existing member invitations">
    <div className="section-heading"><div><h2>Invitation preview</h2><p className="muted">Only current active memberships with a unique, usable email can be invited. Members verify ownership of that exact address before linking their existing record.</p></div></div>
    <div className="madhouse-invitation-metrics" aria-label="Invitation counts">
      <article><strong>{preview.eligible_count ?? 0}</strong><span>Eligible to invite</span></article>
      <article><strong>{preview.counts?.already_linked ?? 0}</strong><span>Already linked</span></article>
      <article><strong>{preview.counts?.missing_email ?? 0}</strong><span>Email missing</span></article>
      <article><strong>{(preview.counts?.invalid_email ?? 0) + (preview.counts?.shared_or_ambiguous_email ?? 0) + (preview.counts?.shared_or_placeholder ?? 0)}</strong><span>Shared or invalid email</span></article>
      <article><strong>{(preview.counts?.queued ?? 0) + (preview.counts?.sent ?? 0)}</strong><span>Pending or sent</span></article>
      <article><strong>{preview.counts?.completed ?? 0}</strong><span>Completed</span></article>
      <article><strong>{unlinkedCount}</strong><span>Not linked to R12</span></article>
      <article><strong>{duplicateCount}</strong><span>Duplicate or shared email</span></article>
      <article><strong>{excludedCount}</strong><span>Excluded from invitation</span></article>
    </div>
    <p className="muted">No invitation is sent until an authorised manager confirms below. The link expires after seven days. Existing membership history and payer arrangements remain unchanged; this does not request payment or enable physical door access.</p>
    {!deliveryReady ? <p role="status" className="muted">Sending is disabled until the invitation signing secret, email transport, worker credentials and the explicit invitation-delivery feature flag are configured.</p> : null}
    <button type="button" className="primary" disabled={pending || !deliveryReady || !sendable.length} onClick={send}>
      {pending ? "Queueing invitations…" : `Send invitations to ${sendable.length} eligible members`}
    </button>
    {message ? <p role="status">{message}</p> : null}
    <div className="madhouse-invitation-toolbar"><label>Search members<input type="search" value={search} onChange={event => setSearch(event.target.value)} placeholder="Name, email or status" /></label><label>Show<select value={filter} onChange={event => setFilter(event.target.value)}><option value="all">All members</option><option value="eligible">Eligible to invite</option><option value="excluded">All excluded</option><option value="email">Email needs attention</option><option value="verification">Staff verification needed</option></select></label><span>{visibleRows.length} of {rows.length} members</span></div>
    <div className="madhouse-invitation-table-wrap"><table><thead><tr><th>Member</th><th>Registered email</th><th>Invitation status</th><th>Eligibility / next step</th></tr></thead><tbody>
      {visibleRows.map(row => {
        const state = row.eligibility !== "eligible" ? row.eligibility : row.state;
        const reason = row.sendable ? "Ready to invite" : state === "missing_email" ? "Add a verified member email address." : ["shared_or_placeholder", "shared_or_ambiguous_email"].includes(state) ? "Resolve the duplicate or shared address with the member." : state === "invalid_email" ? "Correct the member email address." : state === "already_linked" ? "This membership is already linked to an R12 account." : state === "completed" ? "Activation is complete." : state === "expired" ? "Review membership validity before issuing another invitation." : state === "revoked" ? "Invitation was revoked; review the member record." : "Review membership eligibility and account ownership.";
        const canReview = !row.sendable && !["already_linked", "completed"].includes(state);
        return <tr key={row.id}><td><strong>{row.display_name}</strong></td><td>{row.masked_email || "Not recorded"}</td><td><span className={`madhouse-invitation-status ${row.sendable ? "is-ready" : ""}`}>{label[row.state] ?? label[row.eligibility] ?? "Staff verification needed"}</span></td><td><span>{reason}</span>{canReview ? <Link href={`/club/members/customer/${encodeURIComponent(row.id)}?org=${encodeURIComponent(organisationId)}`}>Resolve member record</Link> : null}</td></tr>;
      })}
      {!visibleRows.length ? <tr><td colSpan={4}>{rows.length ? "No members match these filters." : "No current active membership records were found."}</td></tr> : null}
    </tbody></table></div>
    <p className="muted">Shared household addresses, duplicate records, account conflicts, unverified addresses and linked memberships are held for staff review. Email alone never merges accounts.</p>
  </section>;
}
