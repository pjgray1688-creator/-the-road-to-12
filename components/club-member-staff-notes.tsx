"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import type { FormEvent } from "react";
import { saveMemberStaffNoteAction } from "@/app/club/members/actions";
import styles from "./club-member-profile-layout.module.css";

export type MemberStaffNote = { id: string; category: "general" | "membership" | "payment" | "access" | "follow_up"; body: string; pinned: boolean; created_by: string; created_by_name?: string | null; updated_by: string; updated_by_name?: string | null; created_at: string; updated_at: string; revision_count: number; revision_history?: Array<{ revision: number; category: MemberStaffNote["category"]; body: string; pinned: boolean; changed_by: string; changed_by_name?: string | null; changed_at: string }> };
export type MemberTimelineEntry = { id: string; at: string; title: string; detail: string; amount?: string; kind: "membership" | "payment" | "account" };

const labels = { general: "General", membership: "Membership", payment: "Payment", access: "Access", follow_up: "Follow-up" } as const;
const timestamp = (value: string) => new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", dateStyle: "medium", timeStyle: "short" }).format(new Date(value));

export function ClubMemberStaffNotes({ organisationId, customerId, notes, entries }: { organisationId: string; customerId: string; notes: MemberStaffNote[]; entries: MemberTimelineEntry[] }) {
  const [category, setCategory] = useState<MemberStaffNote["category"]>("general");
  const [body, setBody] = useState("");
  const [editing, setEditing] = useState<MemberStaffNote>();
  const [pinned, setPinned] = useState(false);
  const [message, setMessage] = useState("");
  const [pending, startTransition] = useTransition();
  const router = useRouter();
  const timeline = [
    ...entries.filter(entry => Number.isFinite(Date.parse(entry.at))).map(entry => ({ ...entry, type: "activity" as const })),
    ...notes.map(note => ({ id: `note:${note.id}`, at: note.updated_at, title: `${labels[note.category]} note${note.pinned ? " · Pinned" : ""}`, detail: note.body, kind: "account" as const, type: "note" as const, note })),
  ].sort((a, b) => Number("note" in b && b.note.pinned) - Number("note" in a && a.note.pinned) || Date.parse(b.at) - Date.parse(a.at));
  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!body.trim()) return;
    startTransition(async () => {
      const result = await saveMemberStaffNoteAction({ organisationId, customerId, noteId: editing?.id, category, body, pinned });
      if (!result.ok) { setMessage(result.error); return; }
      setMessage(editing ? "Note updated. Its previous version remains in the audit history." : "Staff note added.");
      setEditing(undefined); setBody(""); setPinned(false); setCategory("general"); router.refresh();
    });
  }
  function renderTimelineItem(item: (typeof timeline)[number]) {
    return <article key={item.id} className={item.type === "note" ? styles.timelineNote : styles.timelineActivity}>
      <div className={styles.timelineMeta}><strong>{item.title}</strong><time dateTime={item.at}>{timestamp(item.at)}</time></div>
      <p>{item.detail}</p>{item.type === "activity" && item.amount ? <strong>{item.amount}</strong> : null}
      {item.type === "note" ? <div className={styles.noteAudit}><span>Created by {item.note.created_by_name ?? `staff ${item.note.created_by}`} · {item.note.revision_count} saved version{item.note.revision_count === 1 ? "" : "s"}</span><div><details><summary>History</summary>{item.note.revision_history?.map(revision => <div key={revision.revision}><strong>v{revision.revision} · {labels[revision.category]}{revision.pinned ? " · Pinned" : ""}</strong><p>{revision.body}</p><small>{revision.changed_by_name ?? `Staff ${revision.changed_by}`} · {timestamp(revision.changed_at)}</small></div>)}</details><button type="button" className="secondary" onClick={() => { setEditing(item.note); setBody(item.note.body); setCategory(item.note.category); setPinned(item.note.pinned); }}>Edit / pin</button></div></div> : null}
    </article>;
  }
  return <section className={styles.staffNotes} aria-labelledby="staff-notes-title">
    <div className={styles.panelHeading}><div><span className="eyebrow">STAFF ONLY</span><h2 id="staff-notes-title">Staff notes &amp; activity</h2></div></div>
    <form className={styles.noteForm} onSubmit={save}>
      <label>Category<select value={category} onChange={event => setCategory(event.target.value as MemberStaffNote["category"])}>{Object.entries(labels).map(([value, label]) => <option value={value} key={value}>{label}</option>)}</select></label>
      <label className={styles.noteBody}>Note<textarea value={body} onChange={event => setBody(event.target.value)} maxLength={4000} required placeholder="Add a staff note" /></label>
      <label className={styles.pinChoice}><input type="checkbox" checked={pinned} onChange={event => setPinned(event.target.checked)} /> Pin note</label>
      <div className={styles.noteActions}><button className="primary" type="submit" disabled={pending || !body.trim()}>{pending ? "Saving…" : editing ? "Save note" : "Add note"}</button>{editing ? <button type="button" className="secondary" onClick={() => { setEditing(undefined); setBody(""); setPinned(false); setCategory("general"); }}>Cancel edit</button> : null}</div>
    </form>
    {message ? <p role="status">{message}</p> : null}
    <div className={styles.timeline}>{timeline.length ? <>{timeline.slice(0, 8).map(renderTimelineItem)}{timeline.length > 8 ? <details className={styles.olderTimeline}><summary>Show {timeline.length - 8} older entries</summary>{timeline.slice(8).map(renderTimelineItem)}</details> : null}</> : <p className="muted">No notes or recent changes recorded.</p>}</div>
  </section>;
}
