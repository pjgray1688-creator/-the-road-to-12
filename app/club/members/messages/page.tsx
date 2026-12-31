import { redirect } from "next/navigation";
import { serverSupabase } from "@/lib/supabase-server";
import { resolveClubOperationalContext } from "@/lib/club-server-context";
import { AppShell, EmptyState, PageHeader } from "@/components/ui";
import { ClubMemberBroadcast } from "@/components/club-member-broadcast";
import { ClubMemberConversation } from "@/components/club-member-conversation";
import { listDirectMemberMessages } from "@/app/club/members/messages/actions";
export default async function ClubMemberMessages({ searchParams }: { searchParams?: Promise<{ org?: string; customer?: string }> }) {
  const client = await serverSupabase(); const { data: { user } } = await client.auth.getUser(); if (!user) redirect("/account?app=club&mode=signIn&next=%2Fclub%2Fmembers%2Fmessages");
  const params = await searchParams; const context = await resolveClubOperationalContext(client, user.id, params?.org);
  if (!context?.navigation.memberMessages || context.organisation.slug !== "madhouse-gym") return <AppShell className="module-page club-page"><PageHeader title="Message members"/><EmptyState title="Message Members access required">This audited broadcast tool is limited to authorised Madhouse managers.</EmptyState></AppShell>;
  if (params?.customer) {
    const customer = await context.repository.getCustomer(context.organisation.id, params.customer);
    if (!customer) return <AppShell className="module-page club-page"><PageHeader title="Member conversation"/><EmptyState title="Member record unavailable">Return to Members and open the member profile again.</EmptyState></AppShell>;
    const history = await listDirectMemberMessages(context.organisation.id, customer.id);
    if (!history.ok) return <AppShell className="module-page club-page"><PageHeader title={`Message ${customer.displayName}`}/><EmptyState title="Conversation history unavailable">{history.error}</EmptyState></AppShell>;
    return <AppShell className="module-page club-page"><PageHeader title={`Message ${customer.displayName}`} description="Individual in-app communication with delivery and read status where available."/><ClubMemberConversation organisationId={context.organisation.id} customerId={customer.id} memberName={customer.displayName} initialMessages={history.messages}/></AppShell>;
  }
  const [locations, preview, historyResult] = await Promise.all([
    context.repository.listLocations(context.organisation.id),
    client.rpc("club_preview_madhouse_member_broadcast", { p_organisation_id: context.organisation.id, p_audience: "all", p_location_id: null, p_customer_ids: [], p_include_email: false }),
    client.rpc("club_list_madhouse_member_broadcasts", { p_organisation_id: context.organisation.id }),
  ]);
  const previewData = preview.data && typeof preview.data === "object" ? preview.data as Record<string, unknown> : {};
  const recipients = Array.isArray(previewData.recipients) ? previewData.recipients as Array<Record<string, unknown>> : [];
  const rows = Array.isArray(historyResult.data) ? historyResult.data as Array<Record<string, unknown>> : [];
  const initialError = preview.error ? "The recipient preview is unavailable. Apply the communications update and reload before sending." : undefined;
  return <AppShell className="module-page club-page"><PageHeader title="Communications" description="Send individual Member app messages or prepare a group announcement."/><ClubMemberBroadcast organisationId={context.organisation.id} locations={locations.filter(x => x.active).map(x => ({id:x.id,name:x.name}))} recipients={recipients.map(x => ({customer_id:String(x.customer_id),name:String(x.name??"Member"),home_location_id:typeof x.home_location_id==="string"?x.home_location_id:null,linked_account:x.channel==="in_app"}))} history={rows} initialError={initialError}/></AppShell>;
}
