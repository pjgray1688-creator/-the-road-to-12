/* eslint-disable react-hooks/error-boundaries, react-hooks/purity */
import { redirect } from "next/navigation";
import Link from "next/link";
import { AppNav } from "@/components/app-nav";
import { ClubSectionNav } from "@/components/club-shell";
import { AppShell, EmptyState, PageHeader, Surface } from "@/components/ui";
import { serverSupabase } from "@/lib/supabase-server";
import { resolveClubOrganisationContext, isClubStaffRole } from "@/lib/club-server-context";
import { membershipPresentation } from "@/lib/club-membership-presentation";
import { applyCanonicalMembershipLifecycle, clubMembershipHasExpiredActiveDates, formatClubMemberDisplayName, selectMembershipForManagement } from "@/lib/club-member-directory";
import type { GraceExtensionContext } from "@/lib/club-payment-grace";
import { type EditableCustomerProfile } from "@/components/club-member-profile-editor";
import { type MembershipManagementDetail } from "@/components/club-membership-manager";
import type { ExistingMemberStripeFlow } from "@/components/club-existing-member-stripe-payments";
import { ClubMemberProfileLayout, type MemberAuditActivity } from "@/components/club-member-profile-layout";
import type { AvailableMembershipReceipt } from "@/components/club-membership-manager";
import type { MemberStaffNote } from "@/components/club-member-staff-notes";
import { membershipPaidThroughDateInput } from "@/lib/club-date-display";
import { validInvitationSecret } from "@/lib/madhouse-member-invitation-token";
import { madhouseCustomerEmailAvailable } from "@/lib/notification-provider";
import { madhouseInvitationDeliveryMode } from "@/lib/madhouse-acceptance";
import { memberInvitationView } from "@/lib/club-member-invitation-view";

type BillingRow = { id: string; amount_minor: number; currency: string; state: string; next_due_at: string; payment_method_family?: string; provider_type?: string; stripe_merchant_entity?: string | null; provider_status?: string; provider_charge_date?: string; mandate_status?: string; collection_status?: string; action_required_reason?: string };
type JoinState = { id: string; status: string; product_name: string; location_name?: string; payment_state: string; checkout_kind?: string; upfront_amount_minor?: number; upfront_payment_state?: string; recurring_authority_state?: string; membership_id?: string; updated_at: string };


export default async function ClubMemberProfilePage({ params, searchParams }: { params: Promise<{ userId: string }>; searchParams?: Promise<{ org?: string; returnTo?: string }> }) {
  const supabase = await serverSupabase();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/account?app=club&mode=signIn");
  const { userId } = await params;
  const pageParams = await searchParams;
  const context = await resolveClubOrganisationContext(supabase, user.id, pageParams?.org);
  if (!context || !isClubStaffRole(context.role)) return <AppShell className="module-page club-page"><PageHeader title="Member" description="This profile is available to authorised Club staff." /><EmptyState title="Club access required">Ask an organisation owner to confirm your operational role.</EmptyState><AppNav /></AppShell>;

  try {
    const member = context.members.find(item => item.userId === decodeURIComponent(userId));
    if (!member) return <AppShell className="module-page club-page"><PageHeader title="Member" /><EmptyState title="Member not found">This person is not part of the selected organisation.</EmptyState><AppNav /></AppShell>;
    const [loadedProfile, products, joinResult, canChangeMembershipAccess, canManageHousehold, canPerformInduction, canExtendPaymentGrace, locations, canEditMemberContact, canViewEmergencyContact, canManageOrders, canManageMemberships, canRecordMembershipCash, canViewAccessCredentials, canManageFamilyPricing, canTakeMembershipPayment, canViewFinance, orders, canLinkMemberAccount, saleCustomerRows] = await Promise.all([
      context.repository.getMemberOperationalProfile(context.organisation.id, member.userId),
      context.repository.listProducts(context.organisation.id, true),
      supabase.rpc("club_get_member_join_state", { p_organisation_id: context.organisation.id, p_user_id: member.userId }),
      context.hasCapability("memberships.end_immediately"),
      context.hasCapability("memberships.assign"),
      context.hasCapability("induction.perform"),
      context.hasCapability("payments.extend_grace"),
      context.repository.listLocations(context.organisation.id),
      context.hasCapability("members.create"),
      Promise.resolve(context.navigation.members),
      context.hasCapability("finance.manage"),
      context.hasCapability("memberships.manage"),
      context.hasCapability("payments.record_cash"),
      context.hasCapability("members.link_account"),
      context.hasCapability("memberships.pricing_sensitive"),
      context.hasCapability("payments.take"),
      context.hasCapability("finance.view"),
      context.repository.listOrdersForMember(context.organisation.id, undefined, member.userId),
      context.hasCapability("members.link_account"),
      context.repository.listCustomers(context.organisation.id),
    ]);
    const profileProjectionResult = loadedProfile.customer && context.organisation.id === "fa44592a-1593-4ad3-a621-63a4a4bcbceb"
      ? await supabase.rpc("club_list_madhouse_member_access_projections", { p_organisation_id: context.organisation.id })
      : { data: null, error: null };
    const profileProjectionRows = !profileProjectionResult.error && Array.isArray(profileProjectionResult.data)
      ? profileProjectionResult.data as Array<{ customer_id?: string; membership_id?: string | null; membership_lifecycle_status?: string; access_allowed?: boolean; state?: string; reason?: string | null; valid_from?: string | null; valid_until?: string | null }>
      : [];
    const memberProjection = loadedProfile.customer
      ? profileProjectionRows.find(row => row.customer_id === loadedProfile.customer?.id)
      : undefined;
    const profile = memberProjection && typeof memberProjection.access_allowed === "boolean"
      ? { ...loadedProfile, memberships: applyCanonicalMembershipLifecycle(loadedProfile.memberships, memberProjection), access: {
        state: memberProjection.access_allowed ? "active" as const : memberProjection.state === "needs_attention" ? "needs_attention" as const : "unavailable" as const,
        ...(memberProjection.reason ? { reason: memberProjection.reason } : {}),
        ...(memberProjection.membership_id ? { membershipId: memberProjection.membership_id } : {}),
        ...(memberProjection.valid_from ? { validFrom: memberProjection.valid_from } : {}),
        ...(memberProjection.valid_until ? { validUntil: memberProjection.valid_until } : {}),
      } }
      : loadedProfile;
    const customer = profile.customer;
    const canManageMemberInvitation = canLinkMemberAccount && ["owner", "gym_admin"].includes(context.role);
    const invitationPreviewResult = customer && context.organisation.slug === "madhouse-gym" && canManageMemberInvitation
      ? await supabase.rpc("club_preview_madhouse_member_activation_invitations", { p_organisation_id: context.organisation.id })
      : { data: null, error: null };
    const invitationRows = invitationPreviewResult.data && typeof invitationPreviewResult.data === "object"
      ? (invitationPreviewResult.data as { members?: Array<{ customer_id?: string; state?: string; eligibility?: string; masked_email?: string; sendable?: boolean; invite_expires_at?: string | null }> }).members ?? []
      : [];
    const invitation = canManageMemberInvitation && context.organisation.slug === "madhouse-gym"
      ? invitationPreviewResult.error
        ? { state: "unavailable", eligibility: "status unavailable", sendable: false }
        : customer ? memberInvitationView(invitationRows, customer.id) : undefined
      : undefined;
    const invitationDeliveryReady = madhouseInvitationDeliveryMode().enabled
      && validInvitationSecret(process.env.R12_MADHOUSE_MEMBER_INVITATION_TOKEN_SECRET)
      && Boolean(process.env.R12_NOTIFICATION_WORKER_SECRET?.trim() || process.env.CRON_SECRET?.trim())
      && madhouseCustomerEmailAvailable();
    const canViewPaymentHistory = canTakeMembershipPayment || canViewFinance;
    const projectedMembership = profile.access?.membershipId
      ? profile.memberships.find(item => item.id === profile.access?.membershipId)
      : undefined;
    const current = projectedMembership && profile.access?.state === "active"
      ? projectedMembership
      : selectMembershipForManagement(profile.memberships);
    const membershipDetailResults = customer && canManageMemberships
      ? await supabase.rpc("club_list_member_membership_management_details", { p_organisation_id: context.organisation.id, p_customer_id: customer.id })
      : { data: [], error: null };
    const currentDetailIsShared = Array.isArray(membershipDetailResults.data)
      && membershipDetailResults.data.some(item => item && typeof item === "object" && "id" in item
        && String((item as { id: unknown }).id) === current?.id
        && ((item as { shared_contract?: unknown }).shared_contract === true || ["Couples Membership", "Family Membership"].includes(String((item as { product_name?: unknown }).product_name))));
    const [availableReceiptsResult, staffNotesResult, auditActivityResult] = customer && canManageMemberships
      ? await Promise.all([
        supabase.rpc("club_list_available_manual_membership_payment_receipts", { p_organisation_id: context.organisation.id }),
        supabase.rpc("club_get_member_staff_notes", { p_organisation_id: context.organisation.id, p_customer_id: customer.id }),
        supabase.rpc("club_get_member_profile_audit_activity", { p_organisation_id: context.organisation.id, p_customer_id: customer.id }),
      ])
      : [{ data: [], error: null }, { data: [], error: null }, { data: [], error: null }];
    const availableReceipts = Array.isArray(availableReceiptsResult.data) ? availableReceiptsResult.data as AvailableMembershipReceipt[] : [];
    const staffNotes = Array.isArray(staffNotesResult.data) ? staffNotesResult.data as MemberStaffNote[] : [];
    const auditActivity = Array.isArray(auditActivityResult.data) ? auditActivityResult.data as MemberAuditActivity[] : [];
    const [contactResult, editableProfileResult, emergencyResult, safetyResult, householdResult, cancellationReview, balance, billingResult, goCardlessResult, stripeResult, stripeSetupFlowsResult] = await Promise.all([
      customer && canEditMemberContact ? supabase.rpc("club_get_member_contact_secure", { p_organisation_id: context.organisation.id, p_user_id: member.userId }) : Promise.resolve({ data: null, error: null }),
      customer && canEditMemberContact ? supabase.rpc("club_get_customer_profile_details", { p_organisation_id: context.organisation.id, p_customer_id: customer.id }) : Promise.resolve({ data: null, error: null }),
      customer && canViewEmergencyContact ? supabase.rpc("club_get_member_emergency_contact", { p_organisation_id: context.organisation.id, p_customer_id: customer.id }) : Promise.resolve({ data: null, error: null }),
      customer ? supabase.rpc("club_get_member_access_safety", { p_organisation_id: context.organisation.id, p_customer_id: customer.id, p_location_id: null }) : Promise.resolve({ data: null, error: null }),
      customer && current && currentDetailIsShared ? supabase.rpc("club_get_membership_household", { p_organisation_id: context.organisation.id, p_membership_id: current.id }) : Promise.resolve({ data: null, error: null }),
      canManageMemberships && current ? supabase.rpc("club_get_scheduled_madhouse_stripe_cancellation", { p_organisation_id: context.organisation.id, p_membership_id: current.id }) : Promise.resolve({ data: null, error: null }),
      customer ? context.repository.getBalanceAccountForCustomer(context.organisation.id, customer.id) : Promise.resolve(undefined),
      customer ? supabase.rpc("club_list_customer_billing_secure", { p_organisation_id: context.organisation.id, p_customer_id: customer.id }) : Promise.resolve({ data: [], error: null }),
      customer && (canExtendPaymentGrace || canRecordMembershipCash) ? supabase.rpc("club_list_customer_gocardless_transactions", { p_organisation_id: context.organisation.id, p_customer_id: customer.id }) : Promise.resolve({ data: [], error: null }),
      customer && canViewPaymentHistory ? supabase.rpc("club_list_customer_stripe_transactions", { p_organisation_id: context.organisation.id, p_customer_id: customer.id }) : Promise.resolve({ data: [], error: null }),
      customer && canManageMemberships ? supabase.rpc("club_list_customer_existing_member_stripe_flows", { p_organisation_id: context.organisation.id, p_customer_id: customer.id }) : Promise.resolve({ data: [], error: null }),
    ]);
    const editableProfile = editableProfileResult.data && typeof editableProfileResult.data === "object" ? editableProfileResult.data as EditableCustomerProfile : undefined;
    const membershipDetails = new Map(Array.isArray(membershipDetailResults.data)
      ? membershipDetailResults.data.flatMap(item => item && typeof item === "object" && "id" in item ? [[String(item.id), item as MembershipManagementDetail] as const] : [])
      : []);
    const familyContracts = Object.fromEntries([...membershipDetails].flatMap(([membershipId, detail]) => detail.shared_contract ? [[membershipId, { amountMinor: detail.billing_arrangement?.amount_minor, frequency: detail.billing_arrangement?.frequency, state: detail.billing_arrangement?.state, paidThroughDate: membershipPaidThroughDateInput(detail.ends_at) || undefined }]] : []));
    const contact = contactResult.data && typeof contactResult.data === "object" ? contactResult.data as { phone?: string | null; address_line_1?: string | null; address_line_2?: string | null; town_city?: string | null; postcode?: string | null } : undefined;
    const emergency = emergencyResult.data && typeof emergencyResult.data === "object" ? emergencyResult.data as { name?: string | null; phone?: string | null } : undefined;
    const stripeCancellationScheduled = cancellationReview.data && typeof cancellationReview.data === "object" && (cancellationReview.data as { available?: unknown }).available === true;
    const hasExpiredActiveMembership = profile.memberships.some(item => clubMembershipHasExpiredActiveDates(item.status, item.startsAt, item.endsAt))
      && !(projectedMembership && profile.access?.state === "active");
    const currentPresentation = current ? membershipPresentation(current.productName, products.some(product => product.id === current.productId && product.isLifetime)) : undefined;
    const safety = safetyResult.data && typeof safetyResult.data === "object" ? safetyResult.data as { ageState?: string; inductionState?: string; inductionRequired?: boolean; twentyFourHourEligible?: boolean; membershipEligible?: boolean; inductionBooking?: { id?: string; startsAt?: string; locationId?: string } | null } : undefined;
    const household = Array.isArray(householdResult.data) ? householdResult.data as Array<{ customerId: string; displayName?: string; billingContact?: boolean; coverageRole?: "adult" | "child" | "other"; accountLinked?: boolean; accessAllowed?: boolean | null; accessState?: string | null }> : [];
    const billingRows = Array.isArray(billingResult.data) ? billingResult.data as BillingRow[] : [];
    const goCardlessTransactions = Array.isArray(goCardlessResult.data) ? goCardlessResult.data as Array<{ id: string; amount_minor: number; currency: string; status: string; charge_date: string | null; account_key: string; reference: string; reconciliation_state: string }> : [];
    const stripeTransactions = Array.isArray(stripeResult.data) ? stripeResult.data as Array<{ id: string; amount_minor: number; currency: string; provider_status: string; event_kind: string | null; provider_account_key: string; provider_transaction_reference: string; provider_created_at: string | null; reconciliation_state: string }> : [];
    const stripeSetupFlows = Array.isArray(stripeSetupFlowsResult.data) ? stripeSetupFlowsResult.data as ExistingMemberStripeFlow[] : [];
    const graceEligibleRows = billingRows.filter(row => ["failed", "grace", "overdue", "retry_scheduled"].includes(row.state));
    const graceContexts = canExtendPaymentGrace ? new Map((await Promise.all(graceEligibleRows.map(async row => {
      const result = await supabase.rpc("club_get_payment_grace_extension_context", { p_organisation_id: context.organisation.id, p_obligation_id: row.id });
      return result.error || !result.data ? undefined : [row.id, result.data as GraceExtensionContext] as const;
    }))).filter((entry): entry is readonly [string, GraceExtensionContext] => Boolean(entry))) : new Map<string, GraceExtensionContext>();
    const joinState = !joinResult.error && joinResult.data && typeof joinResult.data === "object" ? joinResult.data as JoinState : undefined;
    const memberOrders = orders;
    return <AppShell className="module-page club-page"><PageHeader title={formatClubMemberDisplayName(customer?.displayName)} /><ClubSectionNav organisation={context.organisation} role={context.role} contexts={context.availableContexts} />
      <ClubMemberProfileLayout organisationId={context.organisation.id} organisationSlug={context.organisation.slug} asOf={Date.now()} memberUserId={member.userId} memberRole={context.role} profile={profile} customerId={customer?.id} saleCustomers={canManageHousehold ? saleCustomerRows.map(row => ({ id: row.id, displayName: row.displayName, ...(row.email ? { email: row.email } : {}), ...(row.phone ? { phone: row.phone } : {}) })) : []} canAssignMemberships={canManageHousehold} invitation={invitation} invitationDeliveryReady={invitationDeliveryReady} contact={contact} emergency={emergency} emergencyContactUnavailable={Boolean(emergencyResult.error)} safetyUnavailable={Boolean(safetyResult.error)} householdUnavailable={Boolean(householdResult.error)} editableProfile={editableProfile} canEditMemberContact={canEditMemberContact} editLoadFailed={Boolean(editableProfileResult.error)} safety={safety} current={current} hasExpiredActiveMembership={hasExpiredActiveMembership} currentPresentation={currentPresentation} membershipDetails={membershipDetails} availableReceipts={availableReceipts} staffNotes={staffNotes} auditActivity={auditActivity} familyContracts={familyContracts} canManageFamilyPricing={canManageFamilyPricing} products={products} locations={locations} household={household} canManageHousehold={canManageHousehold} canChangeMembershipAccess={canChangeMembershipAccess} canManageMemberships={canManageMemberships} canViewAccessCredentials={canViewAccessCredentials} canRecordMembershipCash={canRecordMembershipCash} canExtendPaymentGrace={canExtendPaymentGrace} canTakeMembershipPayment={canTakeMembershipPayment} canPerformInduction={canPerformInduction} canManageOrders={canManageOrders} canCommunicate={context.navigation.memberMessages} joinState={joinState} billingRows={billingRows} billingHistoryUnavailable={Boolean(billingResult.error)} stripeSetupFlows={stripeSetupFlows} allowSyntheticHandover={process.env.VERCEL_ENV === "preview" && context.organisation.id === "59a3cef9-13ce-4ce3-b231-8011d3c678d4" && customer?.id === "31614680-a955-494c-b42d-b166bfc1d9b0" && member.userId === "a04afec0-399e-4afe-af01-9b61d802951b"} goCardlessTransactions={goCardlessTransactions} goCardlessHistoryUnavailable={Boolean(goCardlessResult.error)} stripeTransactions={stripeTransactions} stripeHistoryUnavailable={Boolean(stripeResult.error)} graceContexts={graceContexts} balance={balance} memberOrders={memberOrders} stripeCancellationScheduled={stripeCancellationScheduled} />
      <Link className="club-profile-back" href={pageParams?.returnTo?.startsWith("/club/members?") ? pageParams.returnTo : `/club/members?org=${encodeURIComponent(context.organisation.id)}`}>‹ <span>Back to members</span></Link><AppNav />
    </AppShell>;
  } catch {
    return <AppShell className="module-page club-page"><PageHeader title="Member" /><EmptyState title="Member profile couldn’t be loaded.">Try again shortly.</EmptyState><AppNav /></AppShell>;
  }
}
