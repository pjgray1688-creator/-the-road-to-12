import Link from "next/link";
import { redirect } from "next/navigation";
import { AppShell, EmptyState, PageHeader, Surface } from "@/components/ui";
import { getServerUser } from "@/lib/supabase-server";
import { listClubOrganisationContexts } from "@/lib/club-server-context";

const titles: Record<string, string> = {
  arrears: "Open payment arrears",
  new_memberships: "New memberships · last seven days",
};
type AlertRow = {
  customer_id?: string; membership_id?: string; display_name?: string;
  product_name?: string; venue_name?: string; created_at?: string;
  amount_minor?: number; currency?: string; next_due_at?: string;
  grace_expires_at?: string; grace_category?: string; access_status?: string;
};
const dateLabel = (value?: string) => value ? new Date(value).toLocaleDateString("en-GB", { timeZone: "Europe/London", day: "numeric", month: "short", year: "numeric" }) : "Not recorded";

export default async function ClubOperationalAlertsPage({ searchParams }: { searchParams: Promise<{ org?: string; alert?: string; location?: string }> }) {
  const params = await searchParams;
  const { client, user } = await getServerUser();
  if (!user) redirect(`/account?app=club&mode=signIn&next=${encodeURIComponent(`/club/operational-alerts?org=${params.org ?? ""}&alert=${params.alert ?? ""}`)}`);
  const contexts = await listClubOrganisationContexts(client, user.id);
  const context = contexts.find(item => item.organisation.id === params.org);
  const alert = params.alert ?? "";
  const permitted = alert === "arrears" ? context?.navigation.payments : alert === "new_memberships" ? context?.navigation.members : false;
  if (!context || !permitted || !titles[alert]) return <AppShell className="module-page club-page"><PageHeader title="Operational alert"/><EmptyState title="This list is unavailable">Choose an organisation with the required management access.</EmptyState></AppShell>;
  const result = alert === "arrears"
    ? await client.rpc("club_get_madhouse_open_arrears", { p_organisation_id: context.organisation.id, p_location_id: params.location ?? null })
    : await client.rpc("club_list_madhouse_recent_membership_sales", { p_organisation_id: context.organisation.id, p_location_id: params.location ?? null, p_limit: 250 });
  const rows = !result.error && Array.isArray(result.data) ? result.data as AlertRow[] : [];
  return <AppShell className="module-page club-page"><PageHeader title={titles[alert]}/><p><Link className="secondary" href={`/club?org=${encodeURIComponent(context.organisation.id)}${params.location ? `&location=${encodeURIComponent(params.location)}` : ""}`}>Back to Club overview</Link></p><Surface>
    {result.error ? <p role="alert">This list could not be loaded. The dashboard does not show a zero count when its data is unavailable.</p> : rows.length ? <div className="club-operational-alert-list">{rows.map((row, index) => {
      const href = row.customer_id ? `/club/members/customer/${encodeURIComponent(row.customer_id)}?org=${encodeURIComponent(context.organisation.id)}` : `/club/members?org=${encodeURIComponent(context.organisation.id)}`;
      const amount = typeof row.amount_minor === "number" ? new Intl.NumberFormat("en-GB", { style: "currency", currency: row.currency || "GBP" }).format(row.amount_minor / 100) : null;
      const grace = row.grace_category === "within_grace" ? "Within seven-day grace" : row.grace_category === "grace_expired" ? "Grace expired" : row.grace_category === "not_eligible" ? "Not eligible for grace" : row.grace_category === "review_required" ? "Payment evidence under review" : null;
      const details = alert === "arrears"
        ? [row.product_name, row.venue_name, amount ? `Outstanding ${amount}` : null, `Due ${dateLabel(row.next_due_at)}`, grace, row.grace_expires_at ? `Grace expires ${dateLabel(row.grace_expires_at)}` : "No grace expiry", row.access_status]
        : [row.product_name, row.venue_name ?? "Home venue not assigned", row.created_at ? `Joined ${dateLabel(row.created_at)}` : null];
      return <article key={`${row.membership_id ?? "row"}:${row.customer_id ?? index}`}><div><strong>{row.display_name ?? "Member record"}</strong><small>{details.filter(Boolean).join(" · ")}</small></div><Link className="secondary" href={href}>Open member profile</Link></article>;
    })}</div> : <EmptyState title={alert === "arrears" ? "No open payment arrears" : "No new memberships"}>There are no records in this list.</EmptyState>}
  </Surface></AppShell>;
}
