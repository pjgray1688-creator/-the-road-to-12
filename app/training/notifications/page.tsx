import { AppNav } from "@/components/app-nav";
import { MemberNotificationCentre } from "@/components/member-notification-centre";
import { AppShell, PageHeader, Surface } from "@/components/ui";

/** Notification inbox inside the installed R12 TWA scope (/training). */
export default function TrainingNotificationsPage() {
  return <AppShell className="module-page member-hub-page"><PageHeader title="Notifications" description="Membership, order and gym updates for your R12 account." /><Surface><MemberNotificationCentre /></Surface><AppNav /></AppShell>;
}
