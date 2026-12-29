import { redirect } from "next/navigation";
import Link from "next/link";
import { serverSupabase } from "@/lib/supabase-server";
import { resolveClubOperationalContext } from "@/lib/club-server-context";
import { AppShell, EmptyState, PageHeader } from "@/components/ui";
import { ClubSectionNav } from "@/components/club-shell";
import { ClubTransformationEnrolments } from "@/components/club-transformation-enrolments";
import styles from "./transformation.module.css";

export default async function TransformationProgrammePage({ searchParams }: { searchParams?: Promise<{ org?: string }> }) {
  const client = await serverSupabase();
  const { data: { user } } = await client.auth.getUser();
  if (!user) redirect("/account?app=club&mode=signIn&next=%2Fclub%2Fprogrammes%2Ftransformation");

  const params = await searchParams;
  const context = await resolveClubOperationalContext(client, user.id, params?.org);
  if (!context?.navigation.programmes || context.organisation.slug !== "madhouse-gym") {
    return <AppShell className="module-page club-page"><PageHeader title="Transformations"/><EmptyState title="Programme management access required">Choose an authorised Madhouse organisation.</EmptyState></AppShell>;
  }

  const [result, requestResult, ptRequestResult] = await Promise.all([
    client.rpc("club_list_madhouse_transformation_enrolments", { p_organisation_id: context.organisation.id }),
    client.rpc("club_list_madhouse_transformation_paypal_requests", { p_organisation_id: context.organisation.id }),
    client.rpc("club_list_madhouse_pt_paypal_requests", { p_organisation_id: context.organisation.id }),
  ]);
  const dataAvailable = !result.error && !requestResult.error && !ptRequestResult.error;
  const rows = Array.isArray(result.data) ? result.data as Array<Record<string, unknown>> : [];
  const requests = Array.isArray(requestResult.data) ? requestResult.data as Array<Record<string, unknown>> : [];
  const ptRequests = Array.isArray(ptRequestResult.data) ? ptRequestResult.data as Array<Record<string, unknown>> : [];

  return <AppShell className={`module-page club-page ${styles.page}`}>
    <PageHeader title="Transformations" description="January 2027 intake · programme payments and participants."/>
    <ClubSectionNav organisation={context.organisation} role={context.role} contexts={context.availableContexts}/>
    <header className={styles.intakeHeader}>
      <div><span className={styles.intakeLabel}>Madhouse programme workspace</span><h2>January 2027 Intake</h2><p>25 January – 4 April 2027 <span aria-hidden="true">·</span> 10 weeks</p></div>
      <div className={styles.actions}><Link className="secondary" href={`/club/classes/diary?org=${encodeURIComponent(context.organisation.id)}`}>Open PT Diary</Link><Link className="secondary" href={`/club/classes?org=${encodeURIComponent(context.organisation.id)}`}>Open Class Timetable</Link></div>
    </header>
    {dataAvailable ? null : <p className={styles.loadWarning} role="status">Some programme records could not be loaded. Summary totals are withheld; retry the page before confirming a payment.</p>}
    <ClubTransformationEnrolments organisationId={context.organisation.id} dataAvailable={dataAvailable}
      rows={rows.map(row => ({ id: String(row.id), member_name: String(row.member_name), member_email: String(row.member_email), payment_status: String(row.payment_status), payment_method: String(row.payment_method ?? "unknown"), amount_minor: Number(row.amount_minor), membership_status: String(row.membership_status ?? "unknown"), intake_code: String(row.intake_code), pt_credits_granted: Number(row.pt_credits_granted ?? 0), class_credits_granted: Number(row.class_credits_granted ?? 0), programme_start: String(row.programme_start), programme_end: String(row.programme_end), created_at: String(row.created_at) }))}
      requests={requests.map(row => ({ id: String(row.id), reference: String(row.reference), intake_code: String(row.intake_code), member_name: String(row.member_name), email: String(row.email), amount_minor: Number(row.amount_minor), payment_status: String(row.payment_status), email_state: String(row.email_state), created_at: String(row.created_at) }))}
      ptRequests={ptRequests.map(row => ({ id: String(row.id), reference: String(row.reference), product_name: String(row.product_name), member_name: String(row.member_name), email: String(row.email), amount_minor: Number(row.amount_minor), payment_status: String(row.payment_status), email_state: String(row.email_state), created_at: String(row.created_at) }))}
    />
  </AppShell>;
}
