"use client";

import { useRef, useState, useTransition } from "react";
import { listDirectMemberMessages, sendDirectMemberMessage, type DirectMessage } from "@/app/club/members/messages/actions";
import styles from "./club-communications.module.css";

export function ClubMemberConversation({ organisationId, customerId, memberName, initialMessages }: { organisationId: string; customerId: string; memberName: string; initialMessages: DirectMessage[] }) {
  const [messages, setMessages] = useState(initialMessages);
  const [title, setTitle] = useState("Message from Madhouse Gym");
  const [body, setBody] = useState("");
  const [feedback, setFeedback] = useState("");
  const [pending, startTransition] = useTransition();
  const requestId = useRef(crypto.randomUUID());

  const refresh = () => startTransition(async () => {
    const result = await listDirectMemberMessages(organisationId, customerId);
    if (result.ok) setMessages(result.messages); else setFeedback(result.error);
  });
  const send = () => startTransition(async () => {
    const result = await sendDirectMemberMessage({ organisationId, customerId, requestId: requestId.current, title, body });
    if (!result.ok) { setFeedback(result.error); return; }
    requestId.current = crypto.randomUUID(); setBody(""); setFeedback("Message queued for the member’s R12 Member inbox. No email or SMS was substituted.");
    const history = await listDirectMemberMessages(organisationId, customerId);
    if (history.ok) setMessages(history.messages);
  });

  return <div className={styles.workspace}>
    <section className={styles.card} aria-labelledby="member-message-compose-heading">
      <h2 id="member-message-compose-heading">New in-app message</h2>
      <p>To {memberName}. This sends to their linked R12 Member account only.</p>
      <div className={styles.form}><label>Title<input value={title} maxLength={100} onChange={event => setTitle(event.target.value)} /></label>
      <label>Message<textarea value={body} rows={5} maxLength={1500} onChange={event => setBody(event.target.value)} /></label>
      <button type="button" disabled={pending || title.trim().length < 3 || body.trim().length < 5} onClick={send}>{pending ? "Sending…" : "Send in-app message"}</button>
      </div>
      {feedback ? <p role="status">{feedback}</p> : null}
    </section>
    <section className={styles.card} aria-labelledby="member-message-history-heading">
      <div className={styles.historyHeading}><h2 id="member-message-history-heading">Communication history</h2><button type="button" disabled={pending} onClick={refresh}>Refresh</button></div>
      {messages.length ? <ol className={styles.messageList}>{[...messages].reverse().map(message => <li key={message.id}>
        <div><strong>{message.title}</strong><span>{message.sender_label} · {new Date(message.created_at).toLocaleString("en-GB", { timeZone: "Europe/London" })}</span></div>
        <p>{message.body}</p>
        <small>Member app: available · Email: not sent (in-app only)</small>
        {message.seen_at ? <small>Read {new Date(message.seen_at).toLocaleString("en-GB", { timeZone: "Europe/London" })}</small> : <small>Not marked read</small>}
      </li>)}</ol> : <p>No direct in-app messages have been sent to this member.</p>}
    </section>
  </div>;
}
