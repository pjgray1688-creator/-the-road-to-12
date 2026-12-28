"use client";

import Link from "next/link";
import { startTransition, useCallback, useEffect, useState } from "react";

type Notice = { id: string; organisationId: string; organisationName: string; category: string; title: string; body: string; href: string; createdAt: string; readAt?: string | null };
type Preference = { organisationId: string; organisationName: string; category: string; emailEnabled: boolean; pushEnabled: boolean };
type Data = { notifications: Notice[]; unreadCount: number; preferences: Preference[]; organisations?: Array<{ id: string; name: string }> };
const categories = ["orders", "billing", "classes", "coaching", "announcements"] as const;
const labels: Record<string,string> = { orders: "Orders and collections", billing: "Membership and payment", classes: "Classes and appointments", coaching: "Coaching updates", announcements: "Gym announcements" };

export function MemberNotificationCentre() {
  const [data, setData] = useState<Data>({ notifications: [], unreadCount: 0, preferences: [], organisations: [] });
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    const response = await fetch("/api/member/notifications", { credentials: "same-origin", cache: "no-store" });
    const value = await response.json().catch(() => null);
    startTransition(() => {
      if (!response.ok || !value) { setError(value?.error ?? "Notifications are unavailable."); return; }
      setData(value as Data); setError("");
      window.dispatchEvent(new Event("r12-notifications-updated"));
    });
  }, []);
  useEffect(() => { void load(); }, [load]);
  const action = async (body: Record<string, unknown>) => {
    setBusy(true); const response = await fetch("/api/member/notifications", { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    setBusy(false); if (!response.ok) { setError("That notification action could not be saved."); return; } await load();
  };
  const organisations = [...new Map([...(data.organisations ?? []).map(item => [item.id, item.name] as const), ...data.notifications.map(item => [item.organisationId, item.organisationName] as const), ...data.preferences.map(item => [item.organisationId, item.organisationName] as const)]).entries()];
  return <div className="member-notification-centre">
    <div className="member-notification-toolbar"><span>{data.unreadCount} unread</span><button type="button" className="secondary" disabled={busy || !data.unreadCount} onClick={() => void action({ action: "mark_all_read" })}>Mark all as read</button></div>
    {error ? <p role="alert">{error}</p> : null}
    {!data.notifications.length && !error ? <p className="muted">You’re all caught up.</p> : data.notifications.map(item => <article className={`member-notification${item.readAt ? " is-read" : " is-unread"}`} key={item.id}>
      <div><small>{item.organisationName} · {new Date(item.createdAt).toLocaleString("en-GB")}</small><h2>{item.title}</h2><p>{item.body}</p><Link href={item.href}>{item.category === "orders" ? "View order" : item.category === "billing" ? "Review membership" : "Open details"}</Link></div>
      {!item.readAt ? <button type="button" className="tertiary-button" disabled={busy} onClick={() => void action({ action: "mark_read", notificationId: item.id })}>Mark read</button> : <span className="muted">Read</span>}
    </article>)}
    <section className="member-notification-preferences"><h2>Notification preferences</h2><p className="muted">Turn off email for a category; in-app notifications stay available. Push delivery is not enabled yet.</p>
      {organisations.map(([organisationId, organisationName]) => <div key={organisationId}><h3>{organisationName}</h3>{categories.map(category => {
        const preference = data.preferences.find(item => item.organisationId === organisationId && item.category === category);
        const enabled = preference?.emailEnabled ?? true;
        return <label key={category}><span>{labels[category]}</span><input type="checkbox" checked={enabled} disabled={busy} onChange={event => void action({ action: "preference", organisationId, category, emailEnabled: event.currentTarget.checked })} /><small>Email {enabled ? "on" : "off"} · In-app on · Push not connected</small></label>;
      })}</div>)}
    </section>
  </div>;
}

export function MemberNotificationNavLink({ href = "/member-hub/notifications", selected = false }: { href?: string; selected?: boolean }) {
  const [unread, setUnread] = useState(0);
  useEffect(() => { let active = true; const refresh = () => { void fetch("/api/member/notifications", { credentials: "same-origin", cache: "no-store" }).then(r => r.ok ? r.json() : null).then(data => { if (active && Number.isInteger(data?.unreadCount)) setUnread(data.unreadCount); }).catch(() => undefined); }; refresh(); window.addEventListener("r12-notifications-updated", refresh); return () => { active = false; window.removeEventListener("r12-notifications-updated", refresh); }; }, []);
  return <Link className={`member-notification-nav-link${selected ? " selected" : ""}`} href={href} aria-current={selected ? "page" : undefined} aria-label={`Notifications${unread ? `, ${unread} unread` : ""}`}><span aria-hidden="true">🔔</span><small>Alerts</small>{unread ? <b>{unread > 99 ? "99+" : unread}</b> : null}</Link>;
}
