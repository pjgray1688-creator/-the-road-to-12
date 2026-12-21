"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { saveMyMadhouseDateOfBirthAction } from "@/app/member-hub/profile/actions";

export function MemberDateOfBirthForm({ current }: { current?: string }) {
  const [date, setDate] = useState(current?.slice(0, 10) ?? ""); const [message, setMessage] = useState(""); const [pending, start] = useTransition(); const router = useRouter();
  return <form className="member-date-of-birth" onSubmit={event => { event.preventDefault(); start(async () => { const result = await saveMyMadhouseDateOfBirthAction(date); setMessage(result.ok ? "Date of birth saved. Access eligibility will be checked separately." : result.error); if (result.ok) router.refresh(); }); }}>
    <label>{current ? "Update date of birth" : "Add date of birth"}<input type="date" required max={new Date().toISOString().slice(0, 10)} value={date} onChange={event => setDate(event.target.value)} /></label>
    <p className="muted">This helps confirm age-based membership access. It does not switch on physical door access.</p>
    <button className="secondary" type="submit" disabled={pending || !date}>{pending ? "Saving…" : "Save date of birth"}</button>
    {message ? <p role="status">{message}</p> : null}
  </form>;
}
