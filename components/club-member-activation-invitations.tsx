"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { sendMadhouseMemberInvitationsAction } from "@/app/club/members/activation/actions";

type InvitationRow = { id: string; display_name: string; masked_email: string; eligibility: string; state: string; invite_expires_at?: string | null; sendable: boolean };
type Preview = { members?: InvitationRow[]; eligible_count?: number; counts?: Record<string, number> };
const label: Record<string, string> = {
  eligible: "Ready to invite", already_linked: "Already linked", missing_email: "Email missing", invalid_email: "Invalid email",
  shared_or_placeholder: "Shared or placeholder email", shared_or_ambiguous_email: "Shared or ambiguous email", account_link_conflict: "Account linked elsewhere",
  queued: "Pending delivery", sent: "Invitation sent", completed: "Completed", expired: "Expired",
  failed: "Failed — can retry", exception: "Staff verification needed", revoked: "Revoked",
};
const reviewExceptionStatuses = new Set(["missing_email", "invalid_email", "shared_or_placeholder", "shared_or_ambiguous_email", "account_link_conflict", "failed", "expired", "exception", "revoked"]);
const settledInvitationStates = new Set(["queued", "sent", "completed", "already_linked"]);
function needsStaffReview(row: InvitationRow) {
  if (settledInvitationStates.has(row.state)) return false;
  return reviewExceptionStatuses.has(row.state) || reviewExceptionStatuses.has(row.eligibility);
}

export function ClubMemberActivationInvitations({ organisationId, preview, deliveryReady }: { organisationId: string; preview: Preview; deliveryReady: boolean }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [message, setMessage] = useState<string>();
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("all");
  const rows = preview.members ?? [];
  const sendable = rows.filter(row => row.sendable);
  const reviewCount = rows.filter(needsStaffReview).length;
  const statusCount = (status: string) => preview.counts?.[status] ?? rows.filter(row => row.state === status).length;
  const visibleRows = rows.filter(row => {
    const query = search.trim().toLocaleLowerCase("en-GB");
    const matchesSearch = !query || `${row.display_name} ${row.masked_email} ${label[row.state] ?? row.state} ${row.eligibility}`.toLocaleLowerCase("en-GB").includes(query);
    const matchesFilter = filter === "all" || (filter === "eligible" ? row.sendable : filter === "queued" ? row.state === "queued" : filter === "sent" ? row.state === "sent" : filter === "completed" ? row.state === "completed" : filter === "failed" ? row.state === "failed" : filter === "expired" ? row.state === "expired" : filter === "email" ? ["missing_email", "invalid_email", "shared_or_placeholder", "shared_or_ambiguous_email"].includes(row.eligibility) || ["missing_email", "invalid_email", "shared_or_placeholder", "shared_or_ambiguous_email"].includes(row.state) : filter === "verification" ? ["exception", "account_link_conflict"].includes(row.state) || ["exception", "account_link_conflict"].includes(row.eligibility) : needsStaffReview(row));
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
    <div className="section-heading"><div><h2>Invitation preview</h2><p className="muted">Current members with a unique email can be invited. Email ownership is verified before linking an existing membership.</p></div></div>
    <div className="madhouse-invitation-metrics" aria-label="Invitation counts">
      <article><strong>{preview.eligible_count ?? 0}</strong><span>Ready to invite</span></article>
      <article><strong>{statusCount("queued")}</strong><span>Pending delivery</span></article>
      <article><strong>{statusCount("sent")}</strong><span>Sent</span></article>
      <article><strong>{statusCount("completed")}</strong><span>Activated</span></article>
      <article><strong>{statusCount("already_linked")}</strong><span>Already linked</span></article>
      <article><strong>{reviewCount}</strong><span>Needs review</span></article>
    </div>
    {!deliveryReady ? <p role="status" className="muted">Sending is disabled until the invitation signing secret, email transport, worker credentials and the explicit invitation-delivery feature flag are configured.</p> : null}
    <button type="button" className="primary" disabled={pending || !deliveryReady || !sendable.length} onClick={send}>
      {pending ? "Queueing invitations…" : `Send invitations to ${sendable.length} eligible members`}
    </button>
    {message ? <p role="status">{message}</p> : null}
    <div className="madhouse-invitation-toolbar"><label>Search members<input type="search" value={search} onChange={event => setSearch(event.target.value)} placeholder="Name, email or status" /></label><label>Show<select value={filter} onChange={event => setFilter(event.target.value)}><option value="all">All statuses</option><option value="eligible">Ready</option><option value="queued">Queued</option><option value="sent">Sent</option><option value="completed">Completed</option><option value="failed">Failed</option><option value="expired">Expired</option><option value="excluded">Other excluded</option><option value="email">Email needs attention</option><option value="verification">Staff verification needed</option></select></label><span>{visibleRows.length} of {rows.length} members</span></div>
    <div className="madhouse-invitation-table-wrap"><table><thead><tr><th>Member</th><th>Registered email</th><th>Invitation status</th><th>Eligibility / action</th></tr></thead><tbody>
      {visibleRows.map(row => {
        const state = settledInvitationStates.has(row.state) ? row.state : row.eligibility !== "eligible" ? row.eligibility : row.state;
        const reason = row.sendable ? "Ready to invite" : state === "queued" ? "Invitation is queued for delivery." : state === "sent" ? "Invitation has been sent." : state === "missing_email" ? "Add a verified member email address." : ["shared_or_placeholder", "shared_or_ambiguous_email"].includes(state) ? "Resolve the duplicate or shared address with the member." : state === "invalid_email" ? "Correct the member email address." : state === "already_linked" ? "This membership is already linked to an R12 account." : state === "completed" ? "Activation is complete." : state === "expired" ? "Review membership validity before issuing another invitation." : state === "revoked" ? "Invitation was revoked; review the member record." : "Review membership eligibility and account ownership.";
        return <tr key={row.id}><td><strong>{row.display_name}</strong></td><td>{row.masked_email || "Not recorded"}</td><td><span className={`madhouse-invitation-status ${row.sendable ? "is-ready" : ""}`}>{label[row.state] ?? label[row.eligibility] ?? "Staff verification needed"}</span></td><td><span>{reason}</span>{row.sendable && deliveryReady ? <button type="button" className="secondary" disabled={pending} onClick={() => { if (!window.confirm(`Queue one secure activation invitation for ${row.display_name}?`)) return; startTransition(async () => { setMessage(undefined); const result = await sendMadhouseMemberInvitationsAction({ organisationId, customerIds: [row.id] }); if (!result.ok) setMessage(result.error); else { setMessage(result.queued ? `Invitation queued for ${row.display_name}.` : `No new invitation queued for ${row.display_name}; an active invitation may already exist.`); router.refresh(); } }); }}>Send / resend</button> : null}</td></tr>;
      })}
      {!visibleRows.length ? <tr><td colSpan={4}>{rows.length ? "No members match these filters." : "No current active membership records were found."}</td></tr> : null}
    </tbody></table></div>
    <p className="muted">Only identity, email, and invitation exceptions require staff review. Email alone never merges accounts.</p>
  </section>;
}
