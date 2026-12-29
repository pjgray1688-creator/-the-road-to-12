import { redirect } from "next/navigation";
import { serverSupabase } from "@/lib/supabase-server";
import { resolveClubOperationalContext } from "@/lib/club-server-context";
import { AppShell, EmptyState, PageHeader } from "@/components/ui";
import { ClubMemberBroadcast } from "@/components/club-member-broadcast";
export default async function ClubMemberMessages({ searchParams }: { searchParams?: Promise<{ org?: string }> }) {
  const client = await serverSupabase(); const { data: { user } } = await client.auth.getUser(); if (!user) redirect("/account?app=club&mode=signIn&next=%2Fclub%2Fmembers%2Fmessages");
  const params = await searchParams; const context = await resolveClubOperationalContext(client, user.id, params?.org);
  if (!context?.navigation.memberMessages || context.organisation.slug !== "madhouse-gym") return <AppShell className="module-page club-page"><PageHeader title="Message members"/><EmptyState title="Message Members access required">This audited broadcast tool is limited to authorised Madhouse managers.</EmptyState></AppShell>;
  const [locations, preview, historyResult] = await Promise.all([
    context.repository.listLocations(context.organisation.id),
    client.rpc("club_preview_madhouse_member_broadcast", { p_organisation_id: context.organisation.id, p_audience: "all", p_location_id: null, p_customer_ids: [] }),
    client.rpc("club_list_madhouse_member_broadcasts", { p_organisation_id: context.organisation.id }),
  ]);
  const previewData = preview.data && typeof preview.data === "object" ? preview.data as Record<string, unknown> : {};
  const recipients = Array.isArray(previewData.recipients) ? previewData.recipients as Array<Record<string, unknown>> : [];
  const rows = Array.isArray(historyResult.data) ? historyResult.data as Array<Record<string, unknown>> : [];
  return <AppShell className="module-page club-page"><PageHeader title="Message members" description="Preview an audience, then queue a deduplicated Member app notification and matching email."/><ClubMemberBroadcast organisationId={context.organisation.id} locations={locations.filter(x => x.active).map(x => ({id:x.id,name:x.name}))} recipients={recipients.map(x => ({customer_id:String(x.customer_id),name:String(x.name??"Member"),home_location_id:typeof x.home_location_id==="string"?x.home_location_id:null}))} history={rows}/></AppShell>;
}
