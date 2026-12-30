import Link from "next/link";
import { redirect } from "next/navigation";
import { AppNav } from "@/components/app-nav";
import { ClubSectionNav } from "@/components/club-shell";
import { EmptyState, PageHeader, Surface, AppShell } from "@/components/ui";
import { resolveClubOperationalContext } from "@/lib/club-server-context";
import { serverSupabase } from "@/lib/supabase-server";
import styles from "./page.module.css";

type Row = Record<string, unknown>;
const value = (row: Row, key: string) => typeof row[key] === "string" ? row[key] as string : "";
const money = (amount: unknown, currency: string) => Number.isSafeInteger(amount)
  ? new Intl.NumberFormat("en-GB", { style: "currency", currency: currency || "GBP" }).format(Number(amount) / 100)
  : "Amount not recorded";
const date = (input: string) => input ? new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", dateStyle: "medium" }).format(new Date(input)) : "Not scheduled";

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
  const rows = !result.error && Array.isArray(result.data) ? result.data as Row[] : [];
  return <AppShell className="module-page club-page">
    <PageHeader title="Recurring payment setup" description="Review active recurring memberships and their current collection arrangements." />
    <ClubSectionNav organisation={context.organisation} role={context.role} contexts={context.availableContexts} locations={locations} locationId={selectedLocation}/>
    <Surface>
      {result.error ? <p role="alert">Payment setup information is unavailable. No member or arrangement was changed.</p> : <>
        <p>{rows.length} recurring membership{rows.length === 1 ? "" : "s"} in this view. Open a member profile to prepare or resend a secure setup link, review payment status, and inspect the audit trail.</p>
        {rows.length ? <div className={styles.tableWrap}><table className={styles.table}><thead><tr><th>Member / payer</th><th>Membership</th><th>Expected method</th><th>Arrangement</th><th>Next collection</th><th>Saved card</th><th>Manage</th></tr></thead><tbody>{rows.map((row, index) => {
          const customerId = value(row, "customer_id");
          const setupState = value(row, "latest_setup_state");
          const arrangementState = value(row, "arrangement_state");
          const method = value(row, "expected_method") || value(row, "provider_type") || "Unconfirmed";
          const status = !value(row, "arrangement_id") ? "No arrangement" : value(row, "provider_authority_state") === "active" && value(row, "collection_status") === "ready" ? "Active" : setupState ? setupState.replaceAll("_", " ") : arrangementState || "Review required";
          return <tr key={`${value(row, "membership_id")}-${customerId || index}`}>
            <td><strong>{value(row, "member_name") || "Payer needs review"}</strong>{value(row, "email") ? <small>{value(row, "email")}</small> : null}{value(row, "venue") ? <small>{value(row, "venue")}</small> : null}</td>
            <td>{value(row, "membership_name") || "Recurring membership"}{Number(row.covered_people) > 1 ? <small>{String(row.covered_people)} individual holders · one payer arrangement</small> : null}</td>
            <td>{method.replaceAll("_", " ")}</td>
            <td>{status}{value(row, "provider_type") ? <small>{value(row, "provider_type")} · {value(row, "collection_control") || "ownership unknown"}</small> : null}</td>
            <td>{date(value(row, "next_due_at"))}{row.amount_minor !== null && row.amount_minor !== undefined ? <small>{money(row.amount_minor, value(row, "currency"))}</small> : null}</td>
            <td>{value(row, "card_brand") && value(row, "card_last4") ? `${value(row, "card_brand")} ···· ${value(row, "card_last4")}${row.card_exp_month ? ` · ${String(row.card_exp_month).padStart(2, "0")}/${String(row.card_exp_year).slice(-2)}` : ""}` : "Not confirmed"}</td>
            <td>{customerId ? <Link className="secondary" href={`/club/members/customer/${encodeURIComponent(customerId)}?org=${encodeURIComponent(context.organisation.id)}`}>Open member</Link> : <span>Resolve payer</span>}</td>
          </tr>;
        })}</tbody></table></div> : <p>No active recurring memberships are available in this view.</p>}
        <p className={styles.note}>This screen does not start collections or change payment arrangements. A new Stripe method is only confirmed after Stripe verifies the setup; existing external arrangements require review before replacement.</p>
      </>}
    </Surface>
    <AppNav/>
  </AppShell>;
}
