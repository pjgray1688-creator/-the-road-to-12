import { redirect } from "next/navigation";
import { AppNav } from "@/components/app-nav";
import { ClubPaymentSetupQueue } from "@/components/club-payment-setup-queue";
import { ClubSectionNav } from "@/components/club-shell";
import { EmptyState, PageHeader, Surface, AppShell } from "@/components/ui";
import type { ClubPaymentSetupQueueRow } from "@/lib/club-payment-setup-queue";
import { resolveClubOperationalContext } from "@/lib/club-server-context";
import { serverSupabase } from "@/lib/supabase-server";
import styles from "./page.module.css";

export default async function ClubRecurringPaymentSetupPage({ searchParams }: { searchParams?: Promise<{ org?: string; location?: string }> }) {
  const client = await serverSupabase();
  const { data: { user } } = await client.auth.getUser();
  if (!user) redirect("/account?app=club&mode=signIn&next=%2Fclub%2Fpayments%2Fsetup");
  const params = await searchParams;
  const context = await resolveClubOperationalContext(client, user.id, params?.org);
  if (!context || !(await context.hasCapability("payments.take"))) return <AppShell className="module-page club-page"><PageHeader title="Recurring payment setup"/><EmptyState title="Payment management access required">This list is available to authorised Madhouse payment managers.</EmptyState><AppNav/></AppShell>;
  const locations = await context.repository.listLocations(context.organisation.id);
  const selectedLocation = params?.location && locations.some(location => location.id === params.location && location.active) ? params.location : undefined;
  if (selectedLocation) {
    const { data: allowed, error } = await client.rpc("club_location_authorized", { p_organisation_id: context.organisation.id, p_location_id: selectedLocation });
    if (error || allowed !== true) return <AppShell className="module-page club-page"><PageHeader title="Recurring payment setup"/><ClubSectionNav organisation={context.organisation} role={context.role} contexts={context.availableContexts}/><EmptyState title="Venue access required">Choose a venue you are authorised to manage.</EmptyState><AppNav/></AppShell>;
  }
  if (context.organisation.id !== "fa44592a-1593-4ad3-a621-63a4a4bcbceb") return <AppShell className="module-page club-page"><PageHeader title="Recurring payment setup"/><EmptyState title="Madhouse payment workflow">This setup queue is currently provided for Madhouse recurring memberships.</EmptyState><AppNav/></AppShell>;
  const result = await client.rpc("club_list_madhouse_recurring_payment_setup_queue", { p_organisation_id: context.organisation.id, p_location_id: selectedLocation ?? null, p_limit: 500 });
  const rows = !result.error && Array.isArray(result.data) ? result.data as ClubPaymentSetupQueueRow[] : [];
  return <AppShell className="module-page club-page">
    <PageHeader title="Recurring payment setup" description="Review active recurring memberships and their current collection arrangements." />
    <ClubSectionNav organisation={context.organisation} role={context.role} contexts={context.availableContexts} locations={locations} locationId={selectedLocation}/>
    <Surface>
      {result.error ? <p role="alert">Payment setup information is unavailable. No member or arrangement was changed.</p> : <>
        <p>Find members who have no recurring arrangement, are completing setup, use a manual payment method, or need a provider review. Open the payer profile to prepare or resend a secure setup link.</p>
        <ClubPaymentSetupQueue organisationId={context.organisation.id} rows={rows} />
        <p className={styles.note}>This screen does not start collections or change payment arrangements. A new Stripe method is only confirmed after Stripe verifies the setup; existing external arrangements require review before replacement.</p>
      </>}
    </Surface>
    <AppNav/>
  </AppShell>;
}
