import Link from "next/link";
import { redirect } from "next/navigation";
import { AppShell, EmptyState, PageHeader, Surface } from "@/components/ui";
import { getServerUser } from "@/lib/supabase-server";
import { listClubOrganisationContexts } from "@/lib/club-server-context";

const titles: Record<string, string> = {
  recent_arrears: "Confirmed arrears in the last seven days",
  failed_payments: "Unresolved failed membership payments",
  expired_cards: "Expired recurring cards",
  expired_direct_debits: "Direct Debit mandates needing attention",
  expired_memberships: "Recently expired memberships without current coverage",
  expired_passes: "Recently expired day and week passes",
  new_customers: "Newly registered members",
  unlinked_current_members: "Current members without an R12 account",
  new_memberships: "New membership sales in the last seven days",
};

type AlertRow = { customer_id?: string; membership_id?: string; display_name?: string; email?: string; product_name?: string; state?: string; amount_minor?: number; next_due_at?: string; ends_at?: string; created_at?: string; reason?: string };

export default async function ClubOperationalAlertsPage({ searchParams }: { searchParams: Promise<{ org?: string; alert?: string; location?: string }> }) {
  const params = await searchParams;
  const { client, user } = await getServerUser();
  if (!user) redirect(`/account?app=club&mode=signIn&next=${encodeURIComponent(`/club/operational-alerts?org=${params.org ?? ""}&alert=${params.alert ?? ""}`)}`);
  const contexts = await listClubOrganisationContexts(client, user.id);
  const context = contexts.find(item => item.organisation.id === params.org);
  if (!context || !context.navigation.members || !titles[params.alert ?? ""]) return <AppShell className="module-page club-page"><PageHeader title="Operational alert"/><EmptyState title="This list is unavailable">Choose an organisation with member-management access.</EmptyState></AppShell>;
  const sales = params.alert === "new_memberships"
    ? await client.rpc("club_list_madhouse_recent_membership_sales", { p_organisation_id: context.organisation.id, p_location_id: params.location ?? null, p_limit: 250 })
    : null;
  const result = sales ?? await client.rpc("club_get_madhouse_operations_dashboard", { p_organisation_id: context.organisation.id });
  const { data, error } = result;
  const rows = !error && data && typeof data === "object" && (Array.isArray(data) ? data : Array.isArray((data as Record<string, unknown>)[params.alert!]))
    ? (Array.isArray(data) ? data : (data as Record<string, unknown>)[params.alert!]) as AlertRow[] : [];
  return <AppShell className="module-page club-page"><PageHeader title={titles[params.alert!]}/><p><Link className="secondary" href={`/club?org=${encodeURIComponent(context.organisation.id)}`}>Back to Club overview</Link></p><Surface>{error ? <p role="alert">This member list could not be loaded. Refresh or ask an administrator to check your access.</p> : rows.length ? <div className="club-operational-alert-list">{rows.map((row, index) => { const href = row.customer_id ? `/club/members/customer/${encodeURIComponent(row.customer_id)}?org=${encodeURIComponent(context.organisation.id)}` : `/club/members?org=${encodeURIComponent(context.organisation.id)}`; const date = row.next_due_at ?? row.ends_at ?? row.created_at; const paidThrough = params.alert === "expired_memberships" && date ? new Date(Date.parse(date) - 86400000).toLocaleDateString("en-GB", { timeZone: "Europe/London" }) : null; const amount = typeof row.amount_minor === "number" ? new Intl.NumberFormat("en-GB", { style: "currency", currency: "GBP" }).format(row.amount_minor / 100) : null; return <article key={`${row.customer_id ?? "none"}:${row.membership_id ?? index}`}><div><strong>{row.display_name ?? "Member record"}</strong><small>{[row.product_name, row.state, amount, paidThrough ? `Paid through ${paidThrough}` : date ? new Date(date).toLocaleDateString("en-GB", { timeZone: "Europe/London" }) : null, row.reason].filter(Boolean).join(" · ")}</small>{row.email ? <small>{row.email}</small> : null}</div><Link className="secondary" href={href}>Open member profile</Link></article>; })}</div> : <EmptyState title="No members in this list">There are no records matching this operational alert.</EmptyState>}</Surface></AppShell>;
}
