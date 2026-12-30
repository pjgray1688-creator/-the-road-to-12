import Link from "next/link";
import { redirect } from "next/navigation";
import { AppNav } from "@/components/app-nav";
import { ClubSectionNav } from "@/components/club-shell";
import { ClubMembershipEligibility } from "@/components/club-membership-eligibility";
import { AppShell, EmptyState, PageHeader, Surface } from "@/components/ui";
import { resolveClubOrganisationContext } from "@/lib/club-server-context";
import { serverSupabase } from "@/lib/supabase-server";
import styles from "./page.module.css";

type Row = Record<string, unknown>;
const text = (value: unknown) => typeof value === "string" ? value : "";
const date = (value: unknown) => typeof value === "string" && Number.isFinite(Date.parse(value))
  ? new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", dateStyle: "medium" }).format(new Date(value)) : "Date unavailable";

export default async function ConcessionEligibilityPage({ searchParams }: { searchParams?: Promise<{ org?: string; location?: string }> }) {
  const client = await serverSupabase();
  const { data: { user } } = await client.auth.getUser();
  if (!user) redirect("/account?app=club&mode=signIn");
  const params = await searchParams;
  const context = await resolveClubOrganisationContext(client, user.id, params?.org);
  if (!context || context.organisation.slug !== "madhouse-gym" || !(await context.repository.hasCapability(context.organisation.id, user.id, "memberships.assign"))) {
    return <AppShell className="module-page club-page"><PageHeader title="Concession eligibility"/><EmptyState title="Management access required">Only authorised Madhouse membership staff can verify concession eligibility.</EmptyState><AppNav/></AppShell>;
  }
  const locations = await context.repository.listLocations(context.organisation.id);
  const selectedLocation = params?.location && locations.some(location => location.id === params.location) ? params.location : null;
  const { data, error } = await client.rpc("club_list_madhouse_pending_concession_verifications", {
    p_organisation_id: context.organisation.id, p_location_id: selectedLocation, p_limit: 250,
  });
  const rows = Array.isArray(data) ? data as Row[] : [];
  return <AppShell className="module-page club-page">
    <PageHeader title="Concession eligibility" description="New Concession Monthly members awaiting an in-gym eligibility check."/>
    <ClubSectionNav organisation={context.organisation} role={context.role} contexts={context.availableContexts}/>
    <Surface>
      <div className="section-heading"><h2>Pending verification</h2><span>{error ? "Unavailable" : `${rows.length} member${rows.length === 1 ? "" : "s"}`}</span></div>
      <nav aria-label="Filter concession queue by venue" className={styles.filters}>
        <Link className={!selectedLocation ? "primary" : "secondary"} href={`/club/members/concession-eligibility?org=${encodeURIComponent(context.organisation.id)}`}>All venues</Link>
        {locations.filter(location => location.active).map(location => <Link key={location.id} className={selectedLocation === location.id ? "primary" : "secondary"} href={`/club/members/concession-eligibility?org=${encodeURIComponent(context.organisation.id)}&location=${encodeURIComponent(location.id)}`}>{location.name}</Link>)}
      </nav>
      {error ? <p role="alert">The verification list could not be loaded. No zero count is shown; refresh or ask an administrator to check the Club database.</p>
        : rows.length ? <div className={styles.tableWrap}><table className={styles.table}><thead><tr><th>Member</th><th>Venue</th><th>Joined</th><th>Membership</th><th>Payment</th><th>Action</th></tr></thead><tbody>{rows.map(row => {
          const requestId = text(row.request_id);
          return <tr key={requestId}><td><Link href={`/club/members/customer/${encodeURIComponent(text(row.customer_id))}?org=${encodeURIComponent(context.organisation.id)}`}><strong>{text(row.member_name) || "Member"}</strong></Link>{text(row.email) ? <small>{text(row.email)}</small> : null}</td><td>{text(row.venue) || "Venue not recorded"}</td><td>{date(row.joined_at)}</td><td>{text(row.membership_name) || "Concession Monthly"}</td><td>{text(row.payment_state)?.replaceAll("_", " ") || "Not recorded"}</td><td><ClubMembershipEligibility organisationId={context.organisation.id} joinRequestId={requestId}/></td></tr>;
        })}</tbody></table></div> : <p>No new concession members are awaiting verification.</p>}
    </Surface>
    <AppNav/>
  </AppShell>;
}
