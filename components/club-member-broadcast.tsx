"use client";
import { useMemo, useState, useTransition } from "react";
import { previewMemberBroadcast, sendMemberBroadcast } from "@/app/club/members/messages/actions";

type Recipient = { customer_id: string; name: string; home_location_id: string | null };
export function ClubMemberBroadcast({ organisationId, locations, recipients, history }: { organisationId: string; locations: Array<{ id: string; name: string }>; recipients: Recipient[]; history: Array<Record<string, unknown>> }) {
  const [audience, setAudience] = useState<"all" | "venue" | "selected">("all"); const [locationId, setLocationId] = useState(""); const [selected, setSelected] = useState<string[]>([]);
  const [appPath, setAppPath] = useState<"/member-hub/shop?org=fa44592a-1593-4ad3-a621-63a4a4bcbceb&category=Programmes"|"/member-hub"|"/member-hub/classes">("/member-hub/shop?org=fa44592a-1593-4ad3-a621-63a4a4bcbceb&category=Programmes");
  const [title, setTitle] = useState("Madhouse 10 Week Transformation Programme"); const [body, setBody] = useState("Join the Madhouse 10 Week Transformation Programme. Full details and checkout are in the Member app Shop.");
  const [preview, setPreview] = useState<{ count: number; recipients: Recipient[] }>(); const [confirm, setConfirm] = useState(false); const [status, setStatus] = useState(""); const [pending, startTransition] = useTransition();
  const selectedRows = useMemo(() => recipients.filter(row => selected.includes(row.customer_id)), [recipients, selected]);
  const updateAudience = (value: "all" | "venue" | "selected") => { setAudience(value); setPreview(undefined); setConfirm(false); };
  const runPreview = () => startTransition(async () => { const result = await previewMemberBroadcast({ organisationId, audience, locationId: audience === "venue" ? locationId : undefined, customerIds: audience === "selected" ? selected : [] }); if (!result.ok) setStatus(result.error); else { setPreview(result.data); setConfirm(false); setStatus(""); } });
  const send = () => startTransition(async () => { const result = await sendMemberBroadcast({ organisationId, audience, locationId: audience === "venue" ? locationId : undefined, customerIds: audience === "selected" ? selected : [], title, body, appPath }); if (!result.ok) setStatus(result.error); else { setStatus(`Announcement queued for ${result.data.recipient_count} members.`); setPreview(undefined); setConfirm(false); } });
  return <div className="club-member-broadcast">
    <section className="club-card"><h2>New announcement</h2><label>Recipients<select value={audience} onChange={e => updateAudience(e.target.value as typeof audience)}><option value="all">All active members</option><option value="venue">One venue</option><option value="selected">Choose individual members</option></select></label>
      {audience === "venue" ? <label>Venue<select value={locationId} onChange={e => { setLocationId(e.target.value); setPreview(undefined); }}><option value="">Choose venue</option>{locations.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label> : null}
      {audience === "selected" ? <fieldset><legend>Members</legend><div style={{ maxHeight: 220, overflow: "auto" }}>{recipients.map(item => <label key={item.customer_id} style={{ display: "flex", gap: 8, alignItems: "center", padding: "5px 0" }}><input type="checkbox" checked={selected.includes(item.customer_id)} onChange={e => setSelected(value => e.target.checked ? [...value, item.customer_id] : value.filter(id => id !== item.customer_id))} />{item.name}</label>)}</div><small>{selectedRows.length} selected</small></fieldset> : null}
      <label>Notification title<input maxLength={100} value={title} onChange={e => { setTitle(e.target.value); setPreview(undefined); }} /></label>
      <label>Message<textarea maxLength={1500} rows={4} value={body} onChange={e => { setBody(e.target.value); setPreview(undefined); }} /></label>
      <label>Member app page<select value={appPath} onChange={e => setAppPath(e.target.value as typeof appPath)}><option value="/member-hub/shop?org=fa44592a-1593-4ad3-a621-63a4a4bcbceb&category=Programmes">10 Week Programme in Shop</option><option value="/member-hub">Member home</option><option value="/member-hub/classes">Classes</option></select></label>
      <button type="button" disabled={pending || (audience === "venue" && !locationId) || (audience === "selected" && !selected.length)} onClick={runPreview}>{pending ? "Loading…" : "Preview recipients"}</button>
      {preview ? <div className="club-broadcast-preview"><strong>{preview.count} recipients</strong><p>Title: {title}</p><p>{body}</p><p>Link: {appPath}</p><details><summary>Review recipient names</summary><ul>{preview.recipients.map(item => <li key={item.customer_id}>{item.name}</li>)}</ul></details><button type="button" disabled={pending} onClick={() => setConfirm(true)}>Review and confirm send</button></div> : null}
      {confirm && preview ? <div role="alertdialog" aria-label="Confirm announcement"><p>Queue this notification and email for {preview.count} members?</p><button type="button" disabled={pending} onClick={send}>Confirm and send</button><button type="button" disabled={pending} onClick={() => setConfirm(false)}>Cancel</button></div> : null}
      {status ? <p role="status">{status}</p> : null}
    </section>
    <section className="club-card"><h2>Sending history</h2>{history.length ? <ul>{history.map(row => <li key={String(row.id)}><strong>{String(row.title)}</strong> · {String(row.recipient_count)} recipients · {new Date(String(row.created_at)).toLocaleString("en-GB")}<p>{String(row.body)}</p></li>)}</ul> : <p>No announcements have been sent.</p>}</section>
  </div>;
}
