import Link from "next/link";
import { redirect } from "next/navigation";
import { AppShell, EmptyState, PageHeader, Surface } from "@/components/ui";
import { serverSupabase } from "@/lib/supabase-server";
import { splitMemberProfileMemberships } from "@/lib/member-profile-view";
import { membershipPaidThroughDate } from "@/lib/club-date-display";
import styles from "./profile.module.css";
import { MadhouseRepeatPassPurchase } from "@/components/madhouse-repeat-pass-purchase";
import { getCurrentMadhouseHealthScreening } from "@/app/club/join/actions";
import { MemberStripePaymentMethod } from "@/components/member-stripe-payment-method";
import { MemberDateOfBirthForm } from "@/components/member-date-of-birth-form";
import { MemberPayNow } from "@/components/member-pay-now";
import { AppNav } from "@/components/app-nav";

type Row = Record<string, unknown>;
const object = (value: unknown): Row => value && typeof value === "object" && !Array.isArray(value) ? value as Row : {};
const text = (value: unknown) => typeof value === "string" ? value : "";
const statusLabel = (status: string) => ({ active: "Active", lifetime: "Lifetime · active", paused: "Paused", expired: "Expired", cancelled: "Cancelled", pending: "Pending" }[status] ?? "Status unavailable");
const localDate = (value: string) => new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", dateStyle: "medium" }).format(new Date(value));

export default async function MemberProfilePage() {
  const client = await serverSupabase();
  const { data: { user } } = await client.auth.getUser();
  if (!user) redirect("/account?mode=signIn&next=%2Fmember-hub%2Fprofile");

  const { data: memberships } = await client.rpc("club_list_my_memberships");
  const rows = Array.isArray(memberships) ? memberships as Row[] : [];
  const madhouse = rows.find(row => text(object(row.organisation).slug) === "madhouse-gym");
  if (!madhouse) return <AppShell className={`module-page member-area-page ${styles.page}`}><PageHeader title="Your profile"/><Surface><EmptyState title="Madhouse profile not linked">Link your existing Madhouse membership to see your member details here.</EmptyState><Link className="member-hub-link" href="/member-hub/link"><strong>Link existing membership</strong></Link></Surface></AppShell>;

  const organisation = object(madhouse.organisation);
  const organisationId = text(organisation.id);
  const [profileResult, repeatPassResult, healthStatusResult, currentHealth, billingResult, paymentFlowResult, recoveryResult, paymentOptionsResult] = await Promise.all([
    client.rpc("club_get_member_operational_profile", { p_organisation_id: organisationId, p_user_id: user.id }),
    client.rpc("club_list_my_madhouse_repeat_pass_options", { p_organisation_id: organisationId }),
    client.rpc("club_get_my_madhouse_health_screening_status", { p_organisation_id: organisationId }),
    getCurrentMadhouseHealthScreening(organisationId),
    client.rpc("club_get_member_billing", { p_organisation_id: organisationId, p_user_id: user.id }),
    client.rpc("club_list_my_madhouse_stripe_flows", { p_organisation_id: organisationId }),
    client.rpc("club_list_my_madhouse_recovery_obligations", { p_organisation_id: organisationId }),
    client.rpc("club_list_my_madhouse_recurring_payment_methods", { p_organisation_id: organisationId }),
  ]);
  const profileData = profileResult.data;
  const repeatPassData = object(repeatPassResult.data);
  const healthStatus = object(healthStatusResult.data);
  const repeatPassOptions = repeatPassData.eligible === true && Array.isArray(repeatPassData.products)
    ? repeatPassData.products.filter((item): item is { id: string; name: string; price_minor: number; duration_days: number } => Boolean(item && typeof item === "object" && typeof (item as Row).id === "string")) as Array<{ id: string; name: string; price_minor: number; duration_days: number }>
    : [];
  const profile = object(profileData);
  const customer = object(profile.customer);
  if (organisationId === "fa44592a-1593-4ad3-a621-63a4a4bcbceb" && typeof customer.id === "string") {
    const projectionResult = await client.rpc("club_get_my_madhouse_member_access_projection", { p_organisation_id: organisationId, p_customer_id: customer.id });
    const projection = object(projectionResult.data);
    if (!projectionResult.error && projection.customer_id === customer.id && typeof projection.access_allowed === "boolean") {
      profile.access = { ...object(profile.access), state: projection.access_allowed ? "active" : projection.state === "needs_attention" ? "needs_attention" : "unavailable", reason: text(projection.reason), membershipId: text(projection.membership_id), validUntil: text(projection.valid_until) };
      if (typeof projection.membership_id === "string" && typeof projection.membership_lifecycle_status === "string" && Array.isArray(profile.memberships)) {
        profile.memberships = profile.memberships.map(value => {
          const membership = object(value);
          return membership.id === projection.membership_id ? { ...membership, status: projection.membership_lifecycle_status } : value;
        });
      }
    }
  }
  const billingRows = Array.isArray(billingResult.data) ? billingResult.data as Row[] : [];
  const recoveryRows = Array.isArray(recoveryResult.data) ? recoveryResult.data as Row[] : [];
  const allBillingRows = [...billingRows, ...recoveryRows.filter(row => !billingRows.some(existing => text(existing.id) === text(row.id)))];
  const paymentFlows = Array.isArray(paymentFlowResult.data) ? paymentFlowResult.data as Row[] : [];
  const paymentOptions = Array.isArray(paymentOptionsResult.data) ? paymentOptionsResult.data as Row[] : [];
  const paymentFlowsUnavailable = Boolean(paymentFlowResult.error);
  const induction = object(profile.induction);
  const inductionState = object(induction.state);
  const displayName = text(customer.display_name) || [text(user.user_metadata?.first_name), text(user.user_metadata?.last_name)].filter(Boolean).join(" ") || text(user.user_metadata?.display_name) || "R12 member";
  const { current: activeMemberships, past: pastMemberships } = splitMemberProfileMemberships(profile.memberships);

  return <AppShell className={`module-page member-area-page ${styles.page}`}>
    <PageHeader title="Your Madhouse membership" description="Membership, gym access and personal details." />

    <Surface className={styles.section}>
      <div className={styles.sectionHeading}><div><span className="eyebrow">PERSONAL DETAILS</span><h2>{displayName}</h2></div></div>
      <dl className={styles.details}>
        <div><dt>Email</dt><dd>{text(user.email) || "Not available"}</dd></div>
        {text(customer.phone) ? <div><dt>Phone</dt><dd>{text(customer.phone)}</dd></div> : null}
        {text(customer.date_of_birth) ? <div><dt>Date of birth</dt><dd>{localDate(text(customer.date_of_birth))}</dd></div> : null}
      </dl>
      <MemberDateOfBirthForm current={text(customer.date_of_birth) || undefined} />
    </Surface>

    <Surface className={styles.section}>
      <div className={styles.sectionHeading}><h2>Membership details</h2></div>
      {activeMemberships.length ? <div className={styles.memberships}>{activeMemberships.map(item => <article className={styles.membership} key={text(item.id)}>
        {(() => { const boundaries = allBillingRows.filter(row => text(row.membership_id) === text(item.id)).map(row => text(row.paid_through_at)).filter(Boolean).sort((a, b) => Date.parse(b) - Date.parse(a)); const paidThrough = item.status === "lifetime" ? "" : boundaries[0] || text(item.ends_at); return <><div><strong>{text(item.product_name) || "Gym membership"}</strong><span className={item.status === "active" || item.status === "lifetime" ? styles.active : styles.paused}>{statusLabel(text(item.status))}</span></div>
        <p>Started {text(item.starts_at) ? localDate(text(item.starts_at)) : "Date not recorded"}{item.status === "lifetime" ? " · Lifetime membership" : paidThrough ? ` · Paid through ${membershipPaidThroughDate(paidThrough)}` : " · No expiry recorded"}</p></>; })()}
        {recoveryRows.filter(row => text(row.membership_id) === text(item.id) && ["due", "failed", "grace", "overdue"].includes(text(row.state)) && typeof row.id === "string").map(row => <div key={text(row.id)}><p role="status">Membership payment outstanding{Number.isSafeInteger(row.amount_minor) ? ` · £${(Number(row.amount_minor) / 100).toFixed(2)}` : ""}{text(row.grace_expires_at) ? ` · Grace until ${localDate(text(row.grace_expires_at))}` : ""}</p><MemberPayNow organisationId={organisationId} obligationId={text(row.id)} /></div>)}
        {item.status === "active" && text(customer.id) ? (() => { const billing = paymentOptions.find(row => text(row.membership_id) === text(item.id) && Number.isSafeInteger(row.amount_minor) && typeof row.next_due_at === "string"); const flows = paymentFlows.filter(flow => text(flow.membership_id) === text(item.id) && typeof flow.state === "string").map(flow => ({ id: text(flow.id), state: text(flow.state), checkout_url: text(flow.checkout_url) || undefined, card_brand: text(flow.card_brand) || undefined, card_last4: text(flow.card_last4) || undefined, card_exp_month: typeof flow.card_exp_month === "number" ? flow.card_exp_month : undefined, card_exp_year: typeof flow.card_exp_year === "number" ? flow.card_exp_year : undefined })); return billing ? <MemberStripePaymentMethod organisationId={organisationId} membershipId={text(item.id)} customerId={text(customer.id)} currentProvider={text(billing.provider_type) || text(billing.payment_method_family) || "manual"} billing={{ amount_minor: Number(billing.amount_minor), currency: text(billing.currency) || "GBP", frequency: text(billing.frequency) || "monthly", next_due_at: text(billing.next_due_at), provider_authority_state: text(billing.provider_authority_state) || undefined, collection_status: text(billing.collection_status) || undefined }} canSetup={billing.can_setup === true} canReplace={billing.can_replace === true} canStartRecurring={billing.can_start_recurring === true} flows={flows} flowUnavailable={paymentFlowsUnavailable} /> : <section className="member-payment-method" aria-label="Recurring membership payment method"><h3>Payment method</h3>{paymentOptionsResult.error || paymentFlowsUnavailable ? <p role="alert">Your payment setup could not be checked. Refresh this page or contact Madhouse staff; no payment was taken.</p> : <p>Your next collection date and amount have not been confirmed in R12, so online payment setup is unavailable. Madhouse staff can check the existing arrangement without changing your membership.</p>}</section>; })() : null}
      </article>)}</div> : <p className={styles.muted}>No active membership is recorded. Contact Madhouse staff if you expected one.</p>}
      {pastMemberships.length ? <details className={styles.history}><summary>Past memberships ({pastMemberships.length})</summary><div>{pastMemberships.map(item => <article key={text(item.id)}><strong>{text(item.product_name) || "Gym membership"}</strong><span>{statusLabel(text(item.status))}{text(item.starts_at) ? ` · Started ${localDate(text(item.starts_at))}` : ""}{text(item.ends_at) ? ` · Ended ${localDate(text(item.ends_at))}` : ""}</span></article>)}</div></details> : null}
    </Surface>

    {currentHealth && repeatPassOptions.length ? <MadhouseRepeatPassPurchase organisationId={organisationId} options={repeatPassOptions} questions={currentHealth.questions} screeningVersionId={currentHealth.id} declarationVersionId={currentHealth.declarationId} /> : null}
    {!repeatPassOptions.length && healthStatus.eligible === true && currentHealth ? <MadhouseRepeatPassPurchase organisationId={organisationId} options={[]} questions={currentHealth.questions} screeningVersionId={currentHealth.id} declarationVersionId={currentHealth.declarationId} renewalOnly renewalDue={healthStatus.due === true} /> : null}

    <Surface className={styles.section}>
      <div className={styles.sectionHeading}><div><span className="eyebrow">ACCESS &amp; INDUCTION</span><h2>Access and induction</h2></div></div>
      <p className={styles.muted}>{profile.access && typeof profile.access === "object" ? `Current door access: ${text(object(profile.access).state) === "active" ? "eligible" : text(object(profile.access).state) === "needs_attention" ? "under review" : "not currently eligible"}. ` : "Current door access could not be verified. "}{inductionState.required === true ? `Induction: ${text(inductionState.state) || "Check current requirements"}. Access also depends on your membership and gym eligibility.` : "Access remains subject to your membership and current eligibility."}</p>
      <Link className={styles.accessLink} href={`/member-hub/access?org=${encodeURIComponent(organisationId)}`}><span><strong>Open Gym Access</strong><small>View access information and any required induction</small></span><b aria-hidden="true">›</b></Link>
      <Link className={styles.accessLink} href={`/member-hub/documents?org=${encodeURIComponent(organisationId)}`}><span><strong>Membership documents</strong><small>View available terms and membership documents</small></span><b aria-hidden="true">›</b></Link>
    </Surface>

    <Surface className={`${styles.section} ${styles.accountSection}`}>
      <div className={styles.sectionHeading}><div><span className="eyebrow">ACCOUNT SETTINGS</span><h2>Security and preferences</h2></div></div>
      <Link className={styles.textLink} href="/account">Edit personal details, password and account settings <span aria-hidden="true">›</span></Link>
    </Surface>
    <AppNav />
  </AppShell>;
}
