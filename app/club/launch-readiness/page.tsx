import { redirect } from "next/navigation";
import Link from "next/link";
import { AppNav } from "@/components/app-nav";
import { ClubSectionNav } from "@/components/club-shell";
import { AppShell, EmptyState, PageHeader, Surface } from "@/components/ui";
import { resolveClubOrganisationContext } from "@/lib/club-server-context";
import { resolveMadhouseSystemAdministratorContext } from "@/lib/club-system-administration";
import { launchReadiness } from "@/lib/launch-readiness";
import { siteUrl } from "@/lib/site-url";
import { serverSupabase } from "@/lib/supabase-server";

const stateLabel = { configured: "Configured", missing: "Missing", invalid: "Invalid", disabled: "Disabled", adapter_unavailable: "Adapter unavailable", external_verification_required: "External verification required" };

export default async function ClubLaunchReadinessPage({ searchParams }: { searchParams?: Promise<{ org?: string }> }) {
  const client = await serverSupabase();
  const { data: { user } } = await client.auth.getUser();
  if (!user) redirect("/account?app=club&mode=signIn&next=%2Fclub%2Flaunch-readiness");
  const context = await resolveClubOrganisationContext(client, user.id, (await searchParams)?.org);
  const systemAdmin = context?.organisation.slug === "madhouse-gym" ? await resolveMadhouseSystemAdministratorContext(client, user, context.organisation.id) : undefined;
  if (!context || (context.organisation.slug === "madhouse-gym" ? !systemAdmin : !["owner", "gym_admin"].includes(context.role))) return <AppShell className="module-page club-page"><PageHeader title="System Administration"/><EmptyState title="Access restricted">Technical system diagnostics are limited to authorised administrators.</EmptyState><AppNav/></AppShell>;
  const checks = launchReadiness();
  const q = `?org=${encodeURIComponent(context.organisation.id)}`;
  const appOrigin = siteUrl();
  return <AppShell className="module-page club-page">
    <PageHeader title="System configuration" description="Configuration presence and format only. Secret values are never shown."/>
    <ClubSectionNav organisation={context.organisation} role={context.role} contexts={context.availableContexts} systemAdministrator={Boolean(systemAdmin)} />
    <Surface><span className="eyebrow">SERVER CONFIGURATION</span><div className="club-list">{checks.map(check=><article className="club-detail-row" key={check.key}><span><strong>{check.label}</strong><small>{check.detail}</small></span><b aria-label={`${check.label}: ${stateLabel[check.state]}`}>{stateLabel[check.state]}</b></article>)}</div><Link className="member-hub-link" href={`/club/launch-readiness/stripe${q}`}>Run read-only Stripe merchant verification</Link></Surface>
    <Surface><span className="eyebrow">PROVIDER DESTINATIONS</span><div className="club-list">
      <div className="club-detail-row"><span><strong>Madhouse Franchise Limited Stripe webhook</strong><small>Membership Checkout, recurring subscriptions/invoices, refunds and disputes. Rotherham and Carlton share this account.</small></span><code>{appOrigin}/api/webhooks/stripe</code></div>
      <div className="club-detail-row"><span><strong>Madhouse Products and Services Limited Stripe webhook</strong><small>Explicitly routed one-off shop and approved service purchases only; separate account and signing secret.</small></span><code>{appOrigin}/api/webhooks/stripe/products-services</code></div>
      <div className="club-detail-row"><span><strong>Madhouse Products and Services class webhook</strong><small>Class Checkout payment reconciliation using its separate endpoint signing secret.</small></span><code>{appOrigin}/api/webhooks/stripe/classes</code></div>
      <div className="club-detail-row"><span><strong>Carlton and Rotherham GoCardless webhooks</strong><small>Register this same endpoint in each separate GoCardless account. R12 identifies the account from its distinct webhook signing secret.</small></span><code>{appOrigin}/api/webhooks/gocardless</code></div>
      <div className="club-detail-row"><span><strong>GoCardless hosted mandate callback</strong><small>R12 selects the API account from the authenticated join request’s venue.</small></span><code>{appOrigin}/api/club/join/gocardless/complete</code></div>
      <div className="club-detail-row"><span><strong>Billing worker</strong><small>GET · Vercel Cron runs daily at 06:00 UTC; Authorization uses CRON_SECRET. R12 collection creation is separately disabled unless R12_GOCARDLESS_COLLECTIONS_ENABLED=true and only account-bound R12 arrangements qualify.</small></span><code>{appOrigin}/api/internal/membership-billing-worker</code></div>
      <div className="club-detail-row"><span><strong>Notification worker</strong><small>GET · Staff invite/resend and member-import activation actions nudge this authenticated outbox worker after responding. Vercel Cron provides a daily 06:15 UTC safety sweep; SMTP must be configured before messages can be claimed. Up to 1,000 messages per run within the bounded worker budget.</small></span><code>{appOrigin}/api/internal/notification-worker</code></div>
    </div><p className="muted">Supabase Auth confirmation and password-reset mail is configured separately in Supabase. Verify its Site URL, redirect allow-list and hosted template before invites.</p></Surface>
    <Surface><span className="eyebrow">SENDER IDENTITIES</span><div className="club-list">{[["Member and account mail","members@r12.live"],["Staff mail","staff@r12.live"],["Madhouse billing","madhouse.accounts@r12.live"]].map(([label,address])=><div className="club-detail-row" key={address}><strong>{label}</strong><code>{address}</code></div>)}</div><p className="muted">Sender domain authentication must be verified with SpaceMail. This page never tests SMTP connectivity or displays credentials.</p><Link href={`/club/staff/email-preview${q}`} className="member-hub-link">Preview and test emails</Link></Surface>
    <Link className="member-hub-link" href={systemAdmin ? `/club/management/system-administration${q}` : `/club/more${q}`}>{systemAdmin ? "Back to System Administration" : "Back to Management"}</Link><AppNav/>
  </AppShell>;
}
