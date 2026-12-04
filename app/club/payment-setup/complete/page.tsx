import { AppShell, PageHeader, Surface } from "@/components/ui";
import { AppNav } from "@/components/app-nav";

export default function ExistingMembershipPaymentSetupCompletePage() {
  return <AppShell className="module-page club-page"><PageHeader eyebrow="MADHOUSE MEMBERSHIP" title="Payment authorisation submitted" description="Stripe has received the member's secure confirmation." /><Surface><p>R12 will update the payment method after Stripe confirms it. This page does not activate recurring billing or change membership access.</p></Surface><AppNav /></AppShell>;
}
