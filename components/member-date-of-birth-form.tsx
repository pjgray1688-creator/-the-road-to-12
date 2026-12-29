"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { saveMyMadhouseDateOfBirthAction } from "@/app/member-hub/profile/actions";
import styles from "./member-date-of-birth-form.module.css";

export function MemberDateOfBirthForm({ current }: { current?: string }) {
  const [date, setDate] = useState(current?.slice(0, 10) ?? ""); const [message, setMessage] = useState(""); const [editing, setEditing] = useState(!current); const [pending, start] = useTransition(); const router = useRouter();
  const formatted = current ? new Intl.DateTimeFormat("en-GB", { dateStyle: "long", timeZone: "UTC" }).format(new Date(`${current.slice(0, 10)}T12:00:00Z`)) : "";
  if (current && !editing) return <div className={styles.summary}><span><small>Date of birth</small><strong>{formatted}</strong></span><button className="tertiary-button" type="button" onClick={() => { setDate(current.slice(0, 10)); setEditing(true); setMessage(""); }}>Edit</button></div>;
  return <form className={styles.form} onSubmit={event => { event.preventDefault(); start(async () => { const result = await saveMyMadhouseDateOfBirthAction(date); setMessage(result.ok ? "Date of birth saved." : result.error); if (result.ok) { setEditing(false); router.refresh(); } }); }}>
    <label>{current ? "Date of birth" : "Date of birth"}<input type="date" required max={new Date().toISOString().slice(0, 10)} value={date} onChange={event => setDate(event.target.value)} /></label>
    <div className={styles.actions}><button className="secondary" type="submit" disabled={pending || !date}>{pending ? "Saving…" : "Save"}</button>{current ? <button className="tertiary-button" type="button" disabled={pending} onClick={() => { setEditing(false); setMessage(""); }}>Cancel</button> : null}</div>
    {message ? <p role="status" className={styles.message}>{message}</p> : null}
  </form>;
}
