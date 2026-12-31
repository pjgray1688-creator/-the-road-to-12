"use client";
import { useMemo, useState, useTransition } from "react";
import { previewMemberBroadcast, sendMemberBroadcast } from "@/app/club/members/messages/actions";
import styles from "./club-communications.module.css";

type Recipient = { customer_id: string; name: string; home_location_id: string | null; linked_account: boolean };
type LinkPath = "/member-hub/shop?org=fa44592a-1593-4ad3-a621-63a4a4bcbceb&category=Services" | "/member-hub" | "/member-hub/classes";
type Preview = { count: number; member_app_count: number; email_only_count: number; include_email: boolean; recipients: Array<Omit<Recipient, "linked_account"> & { channel: "in_app" | "email_only" }> };

export function ClubMemberBroadcast({ organisationId, locations, recipients, history, initialError }: { organisationId: string; locations: Array<{ id: string; name: string }>; recipients: Recipient[]; history: Array<Record<string, unknown>>; initialError?: string }) {
  const [audience, setAudience] = useState<"all" | "venue" | "selected" | "linked">("all");
  const [locationId, setLocationId] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [appPath, setAppPath] = useState<LinkPath | undefined>();
  const [includeEmail, setIncludeEmail] = useState(false);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [preview, setPreview] = useState<Preview>();
  const [confirm, setConfirm] = useState(false);
  const [status, setStatus] = useState(initialError ?? "");
  const [pending, startTransition] = useTransition();
  const linkedRecipients = useMemo(() => recipients.filter(row => row.linked_account), [recipients]);
  const selectedRows = useMemo(() => linkedRecipients.filter(row => selected.includes(row.customer_id)), [linkedRecipients, selected]);
  const filteredLinked = useMemo(() => {
    const term = search.trim().toLocaleLowerCase("en-GB");
    return linkedRecipients.filter(row => !term || row.name.toLocaleLowerCase("en-GB").includes(term));
  }, [linkedRecipients, search]);
  const updateAudience = (value: "all" | "venue" | "selected" | "linked") => {
    setAudience(value);
    if (value === "linked") setSelected(linkedRecipients.map(row => row.customer_id));
    setPreview(undefined);
    setConfirm(false);
    setStatus("");
  };
  const effectiveAudience = audience === "linked" ? "selected" : audience;
  const effectiveCustomers = audience === "linked" ? linkedRecipients.map(row => row.customer_id) : audience === "selected" ? selected : [];
  const invalidate = () => { setPreview(undefined); setConfirm(false); };
  const runPreview = () => startTransition(async () => {
    const result = await previewMemberBroadcast({ organisationId, audience: effectiveAudience, locationId: audience === "venue" ? locationId : undefined, customerIds: effectiveCustomers, includeEmail });
    if (!result.ok) { setStatus(result.error); return; }
    setPreview(result.data); setConfirm(false); setStatus("");
  });
  const send = () => startTransition(async () => {
    const result = await sendMemberBroadcast({ organisationId, audience: effectiveAudience, locationId: audience === "venue" ? locationId : undefined, customerIds: effectiveCustomers, title, body, appPath, includeEmail });
    if (!result.ok) { setStatus(result.error); return; }
    const inbox = `${result.data.member_app_count} linked account${result.data.member_app_count === 1 ? "" : "s"} can see it in the Member inbox`;
    setStatus(includeEmail ? `Message posted for ${inbox}; email queued for ${result.data.recipient_count} recipients.` : `Message posted: ${inbox}.`);
    setPreview(undefined); setConfirm(false);
  });

  return <div className={styles.workspace}>
    <section className={styles.card} aria-labelledby="new-announcement-heading">
      <h2 id="new-announcement-heading">New announcement</h2>
      <div className={styles.form}>
        <div className={styles.formRow}>
          <label>Recipients<select value={audience} onChange={event => updateAudience(event.target.value as typeof audience)}>
            <option value="all">All eligible members</option><option value="venue">One venue</option>
            <option value="linked">All linked Member accounts</option><option value="selected">Selected linked members</option>
          </select></label>
          {audience === "venue" ? <label>Venue<select value={locationId} onChange={event => { setLocationId(event.target.value); invalidate(); }}><option value="">Choose venue</option>{locations.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label> : null}
        </div>
        {audience === "selected" ? <div className={styles.recipientSelection}>
          <div className={styles.selectionSummary}><strong>{selectedRows.length} linked member{selectedRows.length === 1 ? "" : "s"} selected</strong><button type="button" className={styles.smallButton} onClick={() => { setPickerOpen(value => !value); setSearch(""); }} aria-expanded={pickerOpen}>{pickerOpen ? "Close picker" : "Choose recipients"}</button></div>
          {selectedRows.length ? <ul className={styles.recipientTags}>{selectedRows.map(row => <li key={row.customer_id}><span>{row.name}</span><button type="button" aria-label={`Remove ${row.name}`} onClick={() => { setSelected(value => value.filter(id => id !== row.customer_id)); invalidate(); }}>Remove</button></li>)}</ul> : <p className={styles.hint}>Choose one or more linked accounts. Unlinked members cannot receive an in-app message.</p>}
          {pickerOpen ? <div className={styles.recipientPicker}>
            <label>Search linked members<input type="search" value={search} onChange={event => setSearch(event.target.value)} placeholder="Search by member name" /></label>
            <div className={styles.memberChoices} role="group" aria-label="Linked recipients">{filteredLinked.length ? filteredLinked.map(item => <label key={item.customer_id} className={styles.memberChoice}><input type="checkbox" checked={selected.includes(item.customer_id)} onChange={event => { setSelected(value => event.target.checked ? [...new Set([...value, item.customer_id])] : value.filter(id => id !== item.customer_id)); invalidate(); }} />{item.name}</label>) : <p className={styles.hint}>No linked members match that search.</p>}</div>
            <button type="button" onClick={() => setPickerOpen(false)}>Confirm recipients</button>
          </div> : null}
        </div> : null}
        <label>Notification title<input maxLength={100} value={title} onChange={event => { setTitle(event.target.value); invalidate(); }} placeholder="Add a title" /></label>
        <label>Message<textarea maxLength={1500} rows={4} value={body} onChange={event => { setBody(event.target.value); invalidate(); }} placeholder="Write your message" /></label>
        <div className={styles.formRow}>
          <label>Member app destination<select value={appPath ?? ""} onChange={event => { setAppPath(event.target.value ? event.target.value as LinkPath : undefined); invalidate(); }}><option value="">No link</option><option value="/member-hub/shop?org=fa44592a-1593-4ad3-a621-63a4a4bcbceb&category=Services">Transformation programme in Shop</option><option value="/member-hub">Member home</option><option value="/member-hub/classes">Classes</option></select></label>
          <label className={styles.emailToggle}><input type="checkbox" checked={includeEmail} onChange={event => { setIncludeEmail(event.target.checked); invalidate(); }} />Also send by email</label>
        </div>
        <p className={styles.hint}>Email is optional. Without it, only linked accounts receive an in-app message; no channel is substituted automatically.</p>
        <button type="button" disabled={pending || title.trim().length < 3 || body.trim().length < 5 || (audience === "venue" && !locationId) || (audience === "selected" && !selected.length)} onClick={runPreview}>{pending ? "Loading…" : "Preview recipients"}</button>
      </div>
      {preview ? <div className={styles.preview}>
        <strong>{preview.count} recipient{preview.count === 1 ? "" : "s"}</strong>
        <p>Member app inbox: {preview.member_app_count}. {includeEmail ? `Email: ${preview.member_app_count} linked and ${preview.email_only_count} unlinked.` : "Email: not requested."}</p>
        <p><strong>{title}</strong></p><p className={styles.previewBody}>{body}</p><p>Member app page: {appPath ?? "No link"}</p>
        <details><summary>Review recipient names and channels</summary><ul>{preview.recipients.map(item => <li key={item.customer_id}>{item.name} · {item.channel === "email_only" ? "email only" : "Member app"}</li>)}</ul></details>
        <button type="button" disabled={pending || preview.count === 0} onClick={() => setConfirm(true)}>Review and confirm send</button>
      </div> : null}
      {confirm && preview ? <div className={styles.confirmBox} role="alertdialog" aria-label="Confirm announcement"><p>Send this message to {preview.count} recipients? In-app delivery is limited to the {preview.member_app_count} linked accounts{includeEmail ? `; email will also be queued for ${preview.count} recipients` : ". No email will be sent"}.</p><button type="button" disabled={pending} onClick={send}>{pending ? "Queueing…" : "Confirm and send"}</button><button type="button" className={styles.secondaryButton} disabled={pending} onClick={() => setConfirm(false)}>Cancel</button></div> : null}
      {status ? <p className={styles.status} role="status">{status}</p> : null}
    </section>
    <section className={styles.card} aria-labelledby="history-heading">
      <h2 id="history-heading">Sending history</h2>
      {history.length ? <ul className={styles.messageList}>{history.map(row => <li key={String(row.id)} className={styles.historyItem}>
        <div className={styles.historyHead}><strong>{String(row.title)}</strong><span>{new Date(String(row.created_at)).toLocaleString("en-GB", { timeZone: "Europe/London" })}</span></div>
        <p>{String(row.recipient_count)} recipient{Number(row.recipient_count) === 1 ? "" : "s"} · {String(row.created_by_name ?? "Authorised staff")}</p>
        <p className={styles.deliverySummary}>Member app: {String(row.in_app_available ?? 0)} available, {String(row.in_app_read ?? 0)} read.</p>
        <details><summary>Message and delivery details</summary><p className={styles.previewBody}>{String(row.body)}</p><small>{row.email_enabled === false ? "Email was not requested." : `Email: ${String(row.email_sent ?? 0)} sent, ${String(row.email_pending ?? 0)} queued, ${String(row.email_failed ?? 0)} failed. `}In-app messages are available in the recipient inbox; read status is recorded there.</small></details>
      </li>)}</ul> : <p className={styles.empty}>No announcements have been sent.</p>}
    </section>
  </div>;
}
