import { AppShell, PageHeader, Surface } from "@/components/ui";
import { AppNav } from "@/components/app-nav";

export default function ExistingMembershipPaymentSetupCancelledPage() {
  return <AppShell className="module-page club-page"><PageHeader eyebrow="MADHOUSE MEMBERSHIP" title="Payment authorisation cancelled" description="No payment method or recurring billing change was recorded." /><Surface><p>The member can return to the gym team if they want another secure setup link. Existing membership and access remain unchanged.</p></Surface><AppNav /></AppShell>;
}
