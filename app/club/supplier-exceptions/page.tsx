import Link from "next/link";
import { redirect } from "next/navigation";
import { AppShell, BackButton, EmptyState, PageHeader, Surface } from "@/components/ui";
import { ClubSectionNav } from "@/components/club-shell";
import { AppNav } from "@/components/app-nav";
import { serverSupabase } from "@/lib/supabase-server";
import { resolveClubOrganisationContext } from "@/lib/club-server-context";
import { resolveMadhouseSystemAdministratorContext } from "@/lib/club-system-administration";
import { acknowledgeActiveSportsStockActionForm, reconcileActiveSportsStockActions, updateActiveSportsStockActionForm } from "@/app/club/products/actions";

const date = (value: unknown) => typeof value === "string" ? new Date(value).toLocaleString("en-GB", { timeZone: "Europe/London" }) : "Not recorded";
export default async function ActiveSportsExceptionsPage({ searchParams }: { searchParams?: Promise<{ org?: string }> }) {
  const client = await serverSupabase(); const { data: { user } } = await client.auth.getUser(); if (!user) redirect("/account?mode=signIn");
  const org=(await searchParams)?.org; const context=org?await resolveClubOrganisationContext(client,user.id,org):undefined;
  if(!context||!(await resolveMadhouseSystemAdministratorContext(client,user,context.organisation.id))) return <AppShell className="module-page club-page"><PageHeader title="Supplier stock exceptions"/><EmptyState title="Access restricted">Only Peter Gray and Keenan Freer can review Active Sports stock exceptions.</EmptyState><AppNav/></AppShell>;
  const [{data,error}, resolved] = await Promise.all([
    client.rpc("club_list_active_sports_stock_actions",{p_organisation_id:context.organisation.id,p_include_resolved:false}),
    client.rpc("club_list_active_sports_stock_actions",{p_organisation_id:context.organisation.id,p_include_resolved:true}),
  ]);
  const open=!error&&Array.isArray(data)?data as Array<Record<string,unknown>>:[];
  const all=!resolved.error&&Array.isArray(resolved.data)?resolved.data as Array<Record<string,unknown>>:[];
  const history=all.filter(row=>row.status==="resolved"); const q=`?org=${encodeURIComponent(context.organisation.id)}`;
  return <AppShell className="module-page club-page"><PageHeader title="Active Sports order exceptions" description="Compare open customer orders with the latest manually imported supplier stock."/><ClubSectionNav organisation={context.organisation} role={context.role} contexts={context.availableContexts} systemAdministrator/>
    <Surface><h2>Supplier stock source</h2><p>Automated supplier fetching is not configured because a supported data source has not been established. An authorised administrator can upload the latest supplier CSV in <Link href={`/club/shop/supplier-catalogue?org=${encodeURIComponent(context.organisation.id)}`}>Supplier Catalogue settings</Link>, then compare it with this week’s outstanding orders. The Saturday worker compares the latest imported snapshot; it does not fetch stock.</p><form action={async()=>{ "use server"; await reconcileActiveSportsStockActions({organisationId:context.organisation.id}); }}><button className="secondary" type="submit">Compare latest imported stock now</button></form></Surface>
    <Surface><h2>Needs customer follow-up</h2>{error?<EmptyState title="Exceptions could not be loaded">Refresh the page and try again.</EmptyState>:open.length?open.map(action=>{
      const items=Array.isArray(action.order_items)?action.order_items as Array<Record<string,unknown>>:[]; const events=Array.isArray(action.audit_history)?action.audit_history as Array<Record<string,unknown>>:[];
      return <article className="club-detail-row stock-exception" key={String(action.id)}><h3>{String(action.customer_name)} · {String(action.product_name)}{action.variant?` · ${String(action.variant)}`:""}{action.size?` · ${String(action.size)}`:""}</h3>
        <p>Contact: {String(action.customer_email??"No email")} · {String(action.customer_phone??"No phone")}</p>
        <p>Order {String(action.order_id).slice(0,8)} · {String(action.order_status)} · placed {date(action.order_created_at)}</p>
        <p>Affected item: {String(action.product_name)}{action.variant?` · ${String(action.variant)}`:""}{action.size?` · ${String(action.size)}`:""} × {String(action.quantity_affected)}</p>
        <p>Supplier now reports {String(action.supplier_status)} · checked {date(action.availability_checked_at)} · detected {date(action.detected_at)} · last compared {date(action.last_checked_at)}</p>
        <details><summary>Original order details</summary><ul>{items.map((item,index)=><li key={index}>{String(item.product_name)} × {String(item.quantity)} · £{(Number(item.line_total_minor??0)/100).toFixed(2)}</li>)}</ul></details>
        <p>{action.acknowledged_at?`Acknowledged ${date(action.acknowledged_at)} by ${String(action.acknowledged_by_email??"staff")}.`:"Not yet acknowledged."} This remains open until staff resolve it.</p>
        {!action.acknowledged_at?<form action={acknowledgeActiveSportsStockActionForm} className="club-price-match-decision"><input type="hidden" name="organisationId" value={context.organisation.id}/><input type="hidden" name="actionId" value={String(action.id)}/><label>Acknowledgement note (optional)<textarea name="note" maxLength={2000} rows={2} placeholder="Record that this exception is being handled."/></label><button className="secondary" type="submit">Acknowledge exception</button></form>:null}
        <form action={updateActiveSportsStockActionForm} className="club-price-match-decision"><input type="hidden" name="organisationId" value={context.organisation.id}/><input type="hidden" name="actionId" value={String(action.id)}/><label>Follow-up or resolution note<textarea name="note" maxLength={2000} rows={3} placeholder="Record what was discussed or the next step."/></label><label>Agreed alternative product (optional)<input name="alternative" maxLength={500} defaultValue={typeof action.agreed_alternative==="string"?action.agreed_alternative:""}/></label><label><input type="checkbox" name="resolve"/> Resolve this action</label><button className="primary" type="submit">Save update</button></form>
        <details><summary>Audit history</summary>{events.map((event,index)=><p key={index}>{date(event.created_at)} · {String(event.staff_email??"System")} · {String(event.event_type)}{event.note?` · ${String(event.note)}`:""}{event.agreed_alternative?` · Alternative: ${String(event.agreed_alternative)}`:""}</p>)}</details>
      </article>;
    }):<p>No outstanding Active Sports orders are affected by the latest supplier availability.</p>}</Surface>
    <Surface><h2>Resolved history</h2>{history.length?history.map(action=><details key={String(action.id)}><summary>{String(action.customer_name)} · {String(action.product_name)} · resolved {date(action.resolved_at)}</summary><p>Alternative: {String(action.agreed_alternative??"None recorded")}</p>{Array.isArray(action.audit_history)?(action.audit_history as Array<Record<string,unknown>>).map((event,index)=><p key={index}>{date(event.created_at)} · {String(event.staff_email??"System")} · {String(event.event_type)}{event.note?` · ${String(event.note)}`:""}</p>):null}</details>):<p>No resolved supplier exceptions.</p>}</Surface>
    <BackButton href={`/club${q}`}>Back to Club</BackButton><AppNav/></AppShell>;
}
