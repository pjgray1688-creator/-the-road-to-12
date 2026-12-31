/* eslint-disable react-hooks/purity */
import { redirect } from "next/navigation";
import { AppNav } from "@/components/app-nav";
import { AppShell, BackButton, EmptyState, PageHeader, Surface } from "@/components/ui";
import { ClubSectionNav } from "@/components/club-shell";
import { ClubCustomerLink } from "@/components/club-customer-link";
import { ClubMemberActivationEmail } from "@/components/club-member-activation-email";
import { ClubMemberPersonalEmailVerification } from "@/components/club-member-personal-email-verification";
import type { GraceExtensionContext } from "@/lib/club-payment-grace";
import { serverSupabase } from "@/lib/supabase-server";
import { resolveClubOrganisationContext, isClubStaffRole } from "@/lib/club-server-context";
import { clubMembershipHasExpiredActiveDates, formatClubMemberDisplayName, selectMembershipForManagement } from "@/lib/club-member-directory";
import { canonicalMadhouseProfileAccess, type CanonicalMadhouseProfileProjection } from "@/lib/club-member-profile-access";
import { membershipPresentation } from "@/lib/club-membership-presentation";
import { type EditableCustomerProfile } from "@/components/club-member-profile-editor";
import { type MembershipManagementDetail } from "@/components/club-membership-manager";
import type { AvailableMembershipReceipt } from "@/components/club-membership-manager";
import type { MemberStaffNote } from "@/components/club-member-staff-notes";
import { membershipPaidThroughDateInput } from "@/lib/club-date-display";
import { ClubMemberProfileLayout, type MemberAuditActivity } from "@/components/club-member-profile-layout";
import type { ClubMemberOperationalRead } from "@/lib/club-operational";
import styles from "@/components/club-member-management.module.css";

function membershipIsWithinCurrentDateWindow(membership: { startsAt: string; endsAt?: string } | undefined) {
  if (!membership) return false;
  const now = Date.now();
  return Date.parse(membership.startsAt) <= now && (!membership.endsAt || Date.parse(membership.endsAt) > now);
}

export default async function ClubCustomerProfilePage({ params, searchParams }: { params: Promise<{ customerId: string }>; searchParams?: Promise<{ org?: string; returnTo?: string }> }) {
  const supabase = await serverSupabase(); const { data: { user } } = await supabase.auth.getUser(); if (!user) redirect("/account?app=club&mode=signIn");
  const pageParams = await searchParams;
  const context = await resolveClubOrganisationContext(supabase, user.id, pageParams?.org);
  if (!context || !isClubStaffRole(context.role) || !context.navigation.members) return <AppShell className="module-page club-page"><PageHeader eyebrow="R12 CLUB" title="Customer" description="This profile is not available." /><EmptyState title="Club access required">Ask an organisation owner to confirm your operational role.</EmptyState><AppNav /></AppShell>;
  const route = await params;
  const customer = await context.repository.getCustomer(context.organisation.id, decodeURIComponent(route.customerId));
  const membersReturn = pageParams?.returnTo?.startsWith("/club/members?") ? pageParams.returnTo : `/club/members?org=${encodeURIComponent(context.organisation.id)}`;
  if (!customer) return <AppShell className="module-page club-page"><PageHeader eyebrow="R12 CLUB" title="Customer" description="Operational profile." /><EmptyState title="Customer not found">This person is not part of the selected organisation.</EmptyState><BackButton href={membersReturn}>Back to members</BackButton><AppNav /></AppShell>;
  // Once an imported customer has an R12 identity, send staff through the
  // consolidated member profile so both routes share the same management view.
  if (customer.userId) redirect(`/club/members/${encodeURIComponent(customer.userId)}?org=${encodeURIComponent(context.organisation.id)}&returnTo=${encodeURIComponent(membersReturn)}`);
  const [products, locations, billingResult, membershipResult, canChangeMembershipAccess, canManageHousehold, canPerformInduction, canLinkAccounts, canExtendPaymentGrace, canEditProfile, canManageMemberships, canRecordMembershipCash, canManageOrders, canTakePayments, canViewFinance, canManageFamilyPricing, saleCustomerRows] = await Promise.all([context.repository.listProducts(context.organisation.id, true), context.repository.listLocations(context.organisation.id), supabase.rpc("club_list_customer_billing_secure", { p_organisation_id: context.organisation.id, p_customer_id: customer.id }), supabase.rpc("club_list_customer_memberships", { p_organisation_id: context.organisation.id, p_customer_id: customer.id }), context.hasCapability("memberships.end_immediately"), context.hasCapability("memberships.assign"), context.hasCapability("induction.perform"), context.hasCapability("members.link_account"), context.hasCapability("payments.extend_grace"), context.hasCapability("members.create"), context.hasCapability("memberships.manage"), context.hasCapability("payments.record_cash"), context.hasCapability("finance.manage"), context.hasCapability("payments.take"), context.hasCapability("finance.view"), context.hasCapability("memberships.pricing_sensitive"), context.repository.listCustomers(context.organisation.id)]);
  const customerMemberships = Array.isArray(membershipResult.data) ? membershipResult.data as Array<{ id: string; product_name: string; status: string; starts_at: string; ends_at?: string }> : [];
  const billingRows = Array.isArray(billingResult.data) ? billingResult.data as Array<{ id: string; amount_minor: number; currency: string; state: string; next_due_at: string; payment_method_family?: string; provider_type?: string; stripe_merchant_entity?: string | null; cash_channel?: string; frequency?: string; billing_anchor_day?: number; coverage_start_at?: string | null; coverage_end_at?: string | null }> : [];
  const projectionResult = context.organisation.id === "fa44592a-1593-4ad3-a621-63a4a4bcbceb"
    ? await supabase.rpc("club_list_madhouse_member_access_projections", { p_organisation_id: context.organisation.id })
    : { data: null, error: null };
  const projection = !projectionResult.error && Array.isArray(projectionResult.data)
    ? (projectionResult.data as Array<CanonicalMadhouseProfileProjection & { customer_id?: string; membership_lifecycle_status?: string }>).find(row => row.customer_id === customer.id)
    : undefined;
  const canonicalProfileAccess = canonicalMadhouseProfileAccess(context.organisation.id, projection);
  const memberships = customerMemberships.map(item => ({ id: item.id, productId: products.find(product => product.name === item.product_name)?.id ?? "", productName: item.product_name,
    status: projection?.membership_id === item.id && projection.membership_lifecycle_status && projection.membership_lifecycle_status !== "lifetime" ? projection.membership_lifecycle_status : item.status,
    startsAt: item.starts_at, ...(item.ends_at ? { endsAt: item.ends_at } : {}), source: "migration", holderUserIds: customer.userId ? [customer.userId] : [] }));
  const current = selectMembershipForManagement(memberships);
  const activeMembership = current?.status === "active" ? current : undefined;
  const canViewPaymentHistory = canTakePayments || canViewFinance;
  const membershipManagementResults = canManageMemberships && current
    ? await supabase.rpc("club_get_membership_management_detail", { p_organisation_id: context.organisation.id, p_membership_id: current.id }).then(result => [result])
    : [];
  const currentDetailData = membershipManagementResults[0]?.data;
  const currentMembershipIsShared = currentDetailData && typeof currentDetailData === "object"
    && ((currentDetailData as { shared_contract?: unknown }).shared_contract === true || ["Couples Membership", "Family Membership"].includes(String((currentDetailData as { product_name?: unknown }).product_name)));
  const [availableReceiptsResult, staffNotesResult, auditActivityResult] = canManageMemberships
    ? await Promise.all([
      supabase.rpc("club_list_available_manual_membership_payment_receipts", { p_organisation_id: context.organisation.id }),
      supabase.rpc("club_get_member_staff_notes", { p_organisation_id: context.organisation.id, p_customer_id: customer.id }),
      supabase.rpc("club_get_member_profile_audit_activity", { p_organisation_id: context.organisation.id, p_customer_id: customer.id }),
    ])
    : [{ data: [], error: null }, { data: [], error: null }, { data: [], error: null }];
  const availableReceipts = Array.isArray(availableReceiptsResult.data) ? availableReceiptsResult.data as AvailableMembershipReceipt[] : [];
  const staffNotes = Array.isArray(staffNotesResult.data) ? staffNotesResult.data as MemberStaffNote[] : [];
  const auditActivity = Array.isArray(auditActivityResult.data) ? auditActivityResult.data as MemberAuditActivity[] : [];
  const [profileResult, safetyResult, emergencyResult, goCardlessTransactionsResult, orders, balance, stripeHistory, cancellationReview] = await Promise.all([
    canEditProfile ? supabase.rpc("club_get_customer_profile_details", { p_organisation_id: context.organisation.id, p_customer_id: customer.id }) : Promise.resolve({ data: null, error: null }),
    supabase.rpc("club_get_member_access_safety", { p_organisation_id: context.organisation.id, p_customer_id: customer.id, p_location_id: null }),
    supabase.rpc("club_get_member_emergency_contact", { p_organisation_id: context.organisation.id, p_customer_id: customer.id }),
    canRecordMembershipCash || canExtendPaymentGrace ? supabase.rpc("club_list_customer_gocardless_transactions", { p_organisation_id: context.organisation.id, p_customer_id: customer.id }) : Promise.resolve({ data: [], error: null }),
    context.repository.listOrdersForMember(context.organisation.id, customer.id, customer.userId),
    context.repository.getBalanceAccountForCustomer(context.organisation.id, customer.id),
    canViewPaymentHistory ? supabase.rpc("club_list_customer_stripe_transactions", { p_organisation_id: context.organisation.id, p_customer_id: customer.id }) : Promise.resolve({ data: [], error: null }),
    canManageMemberships && current ? supabase.rpc("club_get_scheduled_madhouse_stripe_cancellation", { p_organisation_id: context.organisation.id, p_membership_id: current.id }) : Promise.resolve({ data: null, error: null }),
  ]);
  const householdResult = current && currentMembershipIsShared
    ? await supabase.rpc("club_get_membership_household", { p_organisation_id: context.organisation.id, p_membership_id: current.id })
    : { data: null, error: null };
  const membershipManagement = new Map(current && currentDetailData && typeof currentDetailData === "object" ? [[current.id, currentDetailData as MembershipManagementDetail] as const] : []);
  const familyContracts = Object.fromEntries([...membershipManagement].flatMap(([membershipId, detail]) => detail.shared_contract ? [[membershipId, { amountMinor: detail.billing_arrangement?.amount_minor, frequency: detail.billing_arrangement?.frequency, state: detail.billing_arrangement?.state, paidThroughDate: membershipPaidThroughDateInput(detail.ends_at) || undefined }]] : []));
  const editableProfile = profileResult.data && typeof profileResult.data === "object" ? profileResult.data as EditableCustomerProfile : undefined;
  const householdByMembership = new Map(current ? [[current.id, Array.isArray(householdResult.data) ? householdResult.data as Array<{ customerId: string; displayName?: string; billingContact?: boolean; coverageRole?: "adult" | "child" | "other"; accountLinked?: boolean; accessAllowed?: boolean | null; accessState?: string | null }> : []] as const] : []);
  const safety = safetyResult.data && typeof safetyResult.data === "object" ? safetyResult.data as { ageState?: string; inductionState?: string; inductionRequired?: boolean; membershipEligible?: boolean; blocked?: boolean; reason?: string | null; twentyFourHourEligible?: boolean; inductionBooking?: { id?: string; startsAt?: string; locationId?: string } | null } : undefined;
  const goCardlessTransactions = Array.isArray(goCardlessTransactionsResult.data)
    ? goCardlessTransactionsResult.data as Array<{ id: string; amount_minor: number; currency: string; status: string; charge_date: string | null; created_at: string | null; account_key: string; reference: string; reconciliation_state: string }>
    : [];
  const graceEligibleRows = billingRows.filter(row => ["failed", "grace", "overdue", "retry_scheduled"].includes(row.state));
  const graceContexts = canExtendPaymentGrace ? new Map((await Promise.all(graceEligibleRows.map(async row => {
    const result = await supabase.rpc("club_get_payment_grace_extension_context", { p_organisation_id: context.organisation.id, p_obligation_id: row.id });
    return result.error || !result.data ? undefined : [row.id, result.data as GraceExtensionContext] as const;
  }))).filter((entry): entry is readonly [string, GraceExtensionContext] => Boolean(entry))) : new Map<string, GraceExtensionContext>();
  const physicalLocations = locations.filter(location => location.active);
  const locationId = physicalLocations.length === 1 ? physicalLocations[0].id : undefined;
  const stripeTransactions = Array.isArray(stripeHistory.data) ? stripeHistory.data as Array<{ id: string; amount_minor: number; currency: string; provider_status: string; event_kind: string | null; provider_account_key: string; provider_transaction_reference: string; provider_created_at: string | null; reconciliation_state: string }> : [];
  const stripeCancellationScheduled = cancellationReview.data && typeof cancellationReview.data === "object" && (cancellationReview.data as { available?: unknown }).available === true;
  const hasExpiredActiveMembership = memberships.some(item => clubMembershipHasExpiredActiveDates(item.status, item.startsAt, item.endsAt));
  const activeProduct = products.find(product => product.id === activeMembership?.productId);
  const membershipWithinDates = membershipIsWithinCurrentDateWindow(activeMembership);
  const hasCurrentGymAccess = canonicalProfileAccess?.accessAllowed ?? (!safetyResult.error && (safety?.membershipEligible === true || Boolean(membershipWithinDates && activeProduct?.entitlements?.some(entitlement => entitlement.entitlementKey === "gym_access"))));
  const entitlements = (activeProduct?.entitlements ?? []).map((grant, index) => ({ id: `${activeMembership?.id ?? customer.id}:${index}`, userId: customer.userId ?? customer.id, organisationId: context.organisation.id, membershipId: activeMembership?.id, entitlementKey: grant.entitlementKey, scope: grant.scope, ...(grant.locationIds ? { locationIds: grant.locationIds } : {}), startsAt: activeMembership?.startsAt ?? new Date(0).toISOString(), ...(activeMembership?.endsAt ? { endsAt: activeMembership.endsAt } : {}), source: "migration" as const, ...(grant.allowance ? { allowance: grant.allowance } : {}), ...(grant.discount ? { discount: grant.discount } : {}) }));
  const customerProfile = {
    member: { id: customer.id, organisationId: context.organisation.id, userId: customer.userId ?? customer.id, role: "member", active: true },
    customer: { id: customer.id, displayName: customer.displayName, ...(customer.email ? { email: customer.email } : {}), ...(customer.phone ? { phone: customer.phone } : {}) },
    ...(customer.preferredLocationId ? { homeLocation: { id: customer.preferredLocationId, name: locations.find(item => item.id === customer.preferredLocationId)?.name ?? "Home gym" } } : {}),
    memberships, entitlements, serviceCredits: [],
    access: {
      state: canonicalProfileAccess?.state ?? (hasCurrentGymAccess && !safety?.blocked ? "active" as const : (memberships.some(item => item.status === "active" || item.status === "paused")) ? "needs_attention" as const : "unavailable" as const),
      ...(canonicalProfileAccess ? { ...(canonicalProfileAccess.reason ? { reason: canonicalProfileAccess.reason } : {}), ...(canonicalProfileAccess.membershipId ? { membershipId: canonicalProfileAccess.membershipId } : {}), ...(canonicalProfileAccess.validFrom ? { validFrom: canonicalProfileAccess.validFrom } : {}), ...(canonicalProfileAccess.validUntil ? { validUntil: canonicalProfileAccess.validUntil } : {}) } : safetyResult.error ? { reason: "Access eligibility could not be verified" } : safety?.reason ? { reason: safety.reason } : !hasCurrentGymAccess ? { reason: "No active gym access benefit" } : {}),
      ...(activeProduct?.entitlements?.some(entitlement => entitlement.entitlementKey === "gym_access") ? {
        policy: activeProduct.entitlements.find(entitlement => entitlement.entitlementKey === "gym_access")?.scope === "future_locations" ? "future_locations" : activeProduct.entitlements.find(entitlement => entitlement.entitlementKey === "gym_access")?.scope === "locations" ? "locations" : "organisation",
        permittedLocationIds: activeProduct.entitlements.find(entitlement => entitlement.entitlementKey === "gym_access")?.locationIds ?? null,
      } : {}),
    },
  } as ClubMemberOperationalRead;
  const currentHousehold = current ? householdByMembership.get(current.id) ?? [] : [];
  const memberOrders = orders;
  const accountManagement = <div className={styles.accountContent}><strong>R12 account · Not activated</strong><p className="muted">Linking requires verified proof of ownership. A Club contact email alone never links or merges accounts.</p><ClubCustomerLink organisationId={context.organisation.id} customerId={customer.id} /><ClubMemberPersonalEmailVerification organisationId={context.organisation.id} customerId={customer.id} currentEmail={customer.email} />{canLinkAccounts && customer.email ? <ClubMemberActivationEmail organisationId={context.organisation.id} customerId={customer.id} /> : null}</div>;
  return <AppShell className="module-page club-page">
    <PageHeader eyebrow="R12 CLUB · CUSTOMER" title={formatClubMemberDisplayName(customer.displayName)} description={customer.email ?? "Customer record"} />
    <ClubSectionNav organisation={context.organisation} role={context.role} contexts={context.availableContexts} />
    <ClubMemberProfileLayout organisationId={context.organisation.id} organisationSlug={context.organisation.slug} asOf={Date.now()} memberRole={context.role} profile={customerProfile} customerId={customer.id} saleCustomers={canManageHousehold ? saleCustomerRows.map(row => ({ id: row.id, displayName: row.displayName, ...(row.email ? { email: row.email } : {}), ...(row.phone ? { phone: row.phone } : {}) })) : []} canAssignMemberships={canManageHousehold} canCommunicate={context.navigation.memberMessages} accountManagement={accountManagement} emergency={emergencyResult.data && typeof emergencyResult.data === "object" ? emergencyResult.data as { name?: string | null; phone?: string | null } : undefined} emergencyContactUnavailable={Boolean(emergencyResult.error)} safetyUnavailable={Boolean(safetyResult.error)} householdUnavailable={Boolean(householdResult.error)} contact={editableProfile ? { phone: editableProfile.phone, address_line_1: editableProfile.address_line_1, address_line_2: editableProfile.address_line_2, town_city: editableProfile.town_city, postcode: editableProfile.postcode } : undefined} editableProfile={editableProfile} canEditMemberContact={canEditProfile} editLoadFailed={Boolean(profileResult.error)} safety={safety} current={current} hasExpiredActiveMembership={hasExpiredActiveMembership} currentPresentation={current ? membershipPresentation(current.productName ?? "Membership", products.some(product => product.id === current.productId && product.isLifetime)) : undefined} membershipDetails={membershipManagement} availableReceipts={availableReceipts} staffNotes={staffNotes} auditActivity={auditActivity} familyContracts={familyContracts} canManageFamilyPricing={canManageFamilyPricing} products={products} locations={locations} household={currentHousehold} canManageHousehold={canManageHousehold} canChangeMembershipAccess={canChangeMembershipAccess} canManageMemberships={canManageMemberships} canViewAccessCredentials={canLinkAccounts} canRecordMembershipCash={canRecordMembershipCash} canTakeMembershipPayment={canTakePayments} canExtendPaymentGrace={canExtendPaymentGrace} canPerformInduction={canPerformInduction} canManageOrders={canManageOrders} billingRows={billingRows} billingHistoryUnavailable={Boolean(billingResult.error)} membershipHistoryUnavailable={Boolean(membershipResult.error)} goCardlessTransactions={goCardlessTransactions} goCardlessHistoryUnavailable={Boolean(goCardlessTransactionsResult.error)} stripeTransactions={stripeTransactions} stripeHistoryUnavailable={Boolean(stripeHistory.error)} graceContexts={graceContexts} balance={balance} memberOrders={memberOrders} stripeCancellationScheduled={stripeCancellationScheduled} />
    <BackButton href={membersReturn}>Back to members</BackButton><AppNav />
  </AppShell>;
}
