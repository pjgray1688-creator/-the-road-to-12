import { redirect } from "next/navigation";
import { AppShell, BackButton, EmptyState, PageHeader, Surface } from "@/components/ui";
import { ClubSectionNav } from "@/components/club-shell";
import { AppNav } from "@/components/app-nav";
import { ClubPriceMatchDecision } from "@/components/club-price-match-decision";
import { serverSupabase } from "@/lib/supabase-server";
import { resolveClubOrganisationContext } from "@/lib/club-server-context";
import { resolveMadhouseSystemAdministratorContext } from "@/lib/club-system-administration";

const money = (minor: number | null | undefined) => typeof minor === "number" ? `£${(minor / 100).toFixed(2)}` : "Not available";
export default async function ClubPriceMatchesPage({ searchParams }: { searchParams?: Promise<{ org?: string }> }) {
  const client = await serverSupabase(); const { data: { user } } = await client.auth.getUser();
  if (!user) redirect("/account?mode=signIn");
  const org = (await searchParams)?.org; const context = org ? await resolveClubOrganisationContext(client, user.id, org) : undefined;
  if (!context || !(await resolveMadhouseSystemAdministratorContext(client, user, context.organisation.id))) return <AppShell className="module-page club-page"><PageHeader title="Price match requests"/><EmptyState title="Access restricted">Only Peter Gray and Keenan Freer can review price match requests.</EmptyState><AppNav/></AppShell>;
  const { data, error } = await client.rpc("club_list_price_match_requests", { p_organisation_id: context.organisation.id, p_status: "pending" });
  const requests = !error && Array.isArray(data) ? data as Array<Record<string, unknown>> : [];
  const q = `?org=${encodeURIComponent(context.organisation.id)}`;
  return <AppShell className="module-page club-page"><PageHeader title="Price match requests" description="Review the competitor offer, product availability and proposed price."/><ClubSectionNav organisation={context.organisation} role={context.role} contexts={context.availableContexts} systemAdministrator/><Surface>{error ? <EmptyState title="Requests could not be loaded">Refresh the page or retry shortly.</EmptyState> : requests.length ? requests.map(request => {
    const history = Array.isArray(request.audit_history) ? request.audit_history as Array<Record<string,unknown>> : [];
    return <article className="club-detail-row" key={String(request.id)}><h2>{String(request.product_name)} {request.variant && typeof request.variant === "object" ? `· ${String((request.variant as Record<string,string>).selected ?? "")}` : ""}</h2>
      <p>Customer: {String(request.customer_email ?? "Unknown")} · Submitted {new Date(String(request.created_at)).toLocaleString("en-GB")}</p>
      <p>Retailer: {String(request.retailer_name)} · <a href={String(request.product_url)} target="_blank" rel="noreferrer">Open product link</a></p>
      <p>Competitor total {money(Number(request.competitor_total_minor))} · Our current price {money(Number(request.current_price_minor))} · Supplier cost {money(request.supplier_cost_minor == null ? null : Number(request.supplier_cost_minor))}</p>
      <ClubPriceMatchDecision organisationId={context.organisation.id} requestId={String(request.id)} competitorTotalMinor={Number(request.competitor_total_minor)} supplierCostMinor={request.supplier_cost_minor == null ? null : Number(request.supplier_cost_minor)}/>
      <details><summary>Audit history</summary>{history.map((event,index)=><p key={index}>{new Date(String(event.created_at)).toLocaleString("en-GB")} · {String(event.actor_email ?? "System")} · {String(event.event_type)}</p>)}</details>
    </article>;
  }) : <EmptyState title="No price match requests need review">New requests submitted from the Member Shop will appear here.</EmptyState>}</Surface><BackButton href={`/club${q}`}>Back to Club</BackButton><AppNav/></AppShell>;
}
