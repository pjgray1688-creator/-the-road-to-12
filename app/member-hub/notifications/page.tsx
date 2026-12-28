import { redirect } from "next/navigation";
import { AppNav } from "@/components/app-nav";
import { MemberNotificationCentre } from "@/components/member-notification-centre";
import { AppShell, PageHeader, Surface } from "@/components/ui";
import { getServerUser } from "@/lib/supabase-server";

export default async function MemberNotificationsPage() {
  const { user } = await getServerUser();
  if (!user) redirect("/account?mode=signIn&next=%2Fmember-hub%2Fnotifications");
  return <AppShell className="module-page member-hub-page"><PageHeader title="Notifications" description="Membership, order and gym updates for your R12 account." /><Surface><MemberNotificationCentre /></Surface><AppNav /></AppShell>;
}
