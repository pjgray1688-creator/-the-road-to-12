import Link from "next/link";
import type { ReactNode, CSSProperties } from "react";
import { AvailabilitySettings } from "@/components/availability-settings";

export function AppShell({ children, className = "", style, showMemberAreaReturn = true }: { children: ReactNode; className?: string; style?: CSSProperties; showMemberAreaReturn?: boolean }) {
  return <main className={`app-shell ${className}`.trim()} style={style}>{children}{showMemberAreaReturn && className.includes("member-hub-page") ? <Link className="back-button member-area-return" href="/">Back to R12</Link> : null}</main>;
}

function pageHeaderStatus(eyebrow?: string) {
  if (!eyebrow) return undefined;
  if (eyebrow.includes("AUTHORISED ADMIN ONLY")) return "Authorised admin only";
  if (eyebrow.includes("PRIVILEGED READ ONLY")) return "Restricted read-only access";
  if (eyebrow.includes("READ ONLY")) return "Read-only view";
  if (eyebrow.includes("GOOGLE PLAY REVIEW")) return "Google Play review";
  return undefined;
}

export function PageHeader({ eyebrow, title, description, children }: { eyebrow?: string; title: string; description?: string; children?: ReactNode }) {
  const status = pageHeaderStatus(eyebrow);
  return <header className="page-header"><div className="page-header-identity"><div><h1>{title}</h1>{status && <span className="page-header-status" role="status">{status}</span>}{description && <p className="page-header-description">{description}</p>}</div></div>{children}{title === "Training" && <AvailabilitySettings />}</header>;
}

export function BackButton({ href = "/", children = "Back" }: { href?: string; children?: ReactNode }) {
  return <Link className="back-button" href={href}><span aria-hidden="true">‹</span>{children}</Link>;
}

export function SectionHeader({ eyebrow, title, action }: { eyebrow?: string; title?: string; action?: ReactNode }) {
  return <div className="section-header">{eyebrow && <span className="eyebrow">{eyebrow}</span>}{title && <h2>{title}</h2>}{action}</div>;
}

export function Surface({ children, className = "", id, "aria-label": ariaLabel }: { children: ReactNode; className?: string; id?: string; "aria-label"?: string }) {
  return <section id={id} aria-label={ariaLabel} className={`surface ${className}`.trim()}>{children}</section>;
}

export function NavigationRow({ href, label, detail, children, onClick }: { href?: string; label: string; detail?: string; children?: ReactNode; onClick?: () => void }) {
  const content = <><span><strong>{label}</strong>{detail && <small>{detail}</small>}</span>{children ?? (href || onClick ? <b aria-hidden="true">›</b> : null)}</>;
  return href ? <Link className="navigation-row" href={href}>{content}</Link> : onClick ? <button className="navigation-row" type="button" onClick={onClick}>{content}</button> : <div className="navigation-row">{content}</div>;
}

export function MetricCard({ label, value, detail }: { label: string; value: ReactNode; detail?: ReactNode }) {
  return <div className="metric-card"><span className="eyebrow">{label}</span><strong>{value}</strong>{detail && <small>{detail}</small>}</div>;
}

export function ProgressBar({ value, label }: { value: number; label?: string }) {
  const bounded = Math.max(0, Math.min(100, value));
  return <div className="progress-bar" role="progressbar" aria-valuenow={Math.round(bounded)} aria-valuemin={0} aria-valuemax={100} aria-label={label}><span style={{ width: `${bounded}%` }} /></div>;
}

export function EmptyState({ title, children }: { title: string; children?: ReactNode }) {
  return <div className="empty-state"><strong>{title}</strong>{children && <p>{children}</p>}</div>;
}
