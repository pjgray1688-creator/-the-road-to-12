"use server";

import { revalidatePath } from "next/cache";
import { serverSupabase } from "@/lib/supabase-server";
import { resolveClubOperationalContext } from "@/lib/club-server-context";
import { requiresMadhouseProviderCheckout } from "@/lib/madhouse-billing";
import { nudgeNotificationWorker } from "@/lib/notification-nudge";
import { normalizeStaffCustomerInput } from "@/lib/club-customer-input";

type ActionResult = { ok: true; membershipId: string } | { ok: false; error: string };

export async function revealMemberAccessCredentialsAction(input: { organisationId: string; customerId: string }): Promise<{ ok: true; pin?: string | null; qr?: string | null } | { ok: false; error: string }> {
  try {
    if (!input.organisationId || !input.customerId) return { ok: false, error: "Member credentials are unavailable." };
    const supabase = await serverSupabase();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return { ok: false, error: "Sign in to view member credentials." };
    const { data, error } = await supabase.rpc("club_reveal_existing_member_access_credentials", { p_organisation_id: input.organisationId, p_customer_id: input.customerId });
    if (error || !data || typeof data !== "object") return { ok: false, error: "Existing access credentials could not be retrieved." };
    const result = data as { pin?: unknown; qr?: unknown };
    return { ok: true, pin: typeof result.pin === "string" ? result.pin : null, qr: typeof result.qr === "string" ? result.qr : null };
  } catch {
    return { ok: false, error: "Existing access credentials could not be retrieved." };
  }
}

export async function initiateMembershipCounterPaymentAction(input: { organisationId: string; productId: string; customerId: string; locationId: string; method: "cash" | "bank_transfer" | "external_card"; externalReference?: string; terminalSuccessConfirmed?: boolean; evidenceNote: string; startsAt: string; paymentReceivedAt: string; idempotencyKey: string }): Promise<{ ok: boolean; paymentId?: string; provisionalExpiresAt?: string; error?: string }> {
  try {
    const supabase = await serverSupabase();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return { ok: false, error: "Sign in to record a membership payment." };
    const context = await resolveClubOperationalContext(supabase, user.id, input.organisationId);
    if (!context || !(await context.repository.hasCapability(context.organisation.id, user.id, "payments.take"))) return { ok: false, error: "You don’t have permission to initiate membership payments." };
    if (!input.locationId || !input.productId || !input.customerId || !Number.isFinite(Date.parse(input.startsAt)) || !Number.isFinite(Date.parse(input.paymentReceivedAt)) || input.evidenceNote.trim().length < 8 || (input.method === "bank_transfer" && !input.externalReference?.trim()) || (input.method === "external_card" && !input.terminalSuccessConfirmed)) return { ok: false, error: "Choose a venue and record the required payment evidence." };
    const { data, error } = await supabase.rpc("club_initiate_membership_counter_payment", { p_organisation_id: context.organisation.id, p_product_id: input.productId, p_customer_id: input.customerId, p_location_id: input.locationId, p_method: input.method, p_external_reference: input.externalReference?.trim() || null, p_terminal_success_confirmed: input.terminalSuccessConfirmed === true, p_evidence_note: input.evidenceNote.trim(), p_starts_at: new Date(input.startsAt).toISOString(), p_payment_received_at: new Date(input.paymentReceivedAt).toISOString(), p_idempotency_key: input.idempotencyKey });
    if (error) return { ok: false, error: error.code === "42501" ? "This payment method or venue is not authorised for your account." : error.code === "23505" ? "This payment evidence is already recorded." : "Payment evidence could not be recorded. No membership was activated." };
    revalidatePath("/club/members", "layout");
    return { ok: true, paymentId: data && typeof data === "object" && "id" in data ? String(data.id) : undefined, provisionalExpiresAt: data && typeof data === "object" && "provisional_expires_at" in data && data.provisional_expires_at ? String(data.provisional_expires_at) : undefined };
  } catch { return { ok: false, error: "Payment evidence could not be recorded. No membership was activated." }; }
}

export async function recordMadhouseGoldenTicketCounterSaleAction(input: { organisationId: string; customerId: string; locationId: string; method: "cash" | "bank_transfer" | "external_card"; externalReference?: string; terminalSuccessConfirmed?: boolean; paymentReceivedAt: string; evidenceNote: string; idempotencyKey: string }): Promise<ActionResult> {
  try {
    const supabase = await serverSupabase();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return { ok: false, error: "Sign in to record a Golden Ticket sale." };
    const context = await resolveClubOperationalContext(supabase, user.id, input.organisationId);
    if (!context || context.organisation.id !== "fa44592a-1593-4ad3-a621-63a4a4bcbceb" || !(await context.hasCapability("memberships.assign")) || !(await context.hasCapability("payments.take")) || input.method === "cash" && !(await context.hasCapability("payments.record_cash"))) return { ok: false, error: "Authorised Madhouse membership and payment access is required." };
    if (!input.customerId || !input.locationId || !Number.isFinite(Date.parse(input.paymentReceivedAt)) || input.evidenceNote.trim().length < 8 || input.evidenceNote.trim().length > 500 || input.method === "bank_transfer" && !input.externalReference?.trim() || input.method === "external_card" && input.terminalSuccessConfirmed !== true) return { ok: false, error: "Record the actual receipt method, reference where required and payment evidence." };
    const { data, error } = await supabase.rpc("club_record_madhouse_golden_ticket_counter_sale", {
      p_organisation_id: context.organisation.id, p_customer_id: input.customerId, p_location_id: input.locationId,
      p_method: input.method, p_external_reference: input.externalReference?.trim() || null,
      p_terminal_success_confirmed: input.terminalSuccessConfirmed === true, p_payment_received_at: new Date(input.paymentReceivedAt).toISOString(),
      p_evidence_note: input.evidenceNote.trim(), p_idempotency_key: input.idempotencyKey,
    });
    if (error) return { ok: false, error: error.code === "23505" ? "This Golden Ticket or payment reference is already recorded." : "The in-person lifetime sale could not be recorded; no payment or membership was created." };
    const payload = data && typeof data === "object" ? data as { membership_id?: unknown } : {};
    if (typeof payload.membership_id !== "string") return { ok: false, error: "The sale response could not be verified. Ask an administrator to inspect the payment history before retrying." };
    revalidatePath("/club/members", "layout");
    revalidatePath(`/club/members/customer/${encodeURIComponent(input.customerId)}`);
    revalidatePath("/club/payments");
    return { ok: true, membershipId: payload.membership_id };
  } catch { return { ok: false, error: "The in-person lifetime sale could not be recorded; no payment or membership was created." }; }
}

export async function verifyMembershipCounterPaymentAction(input: { organisationId: string; paymentId: string; decision: "confirmed" | "rejected"; verificationNote: string }): Promise<{ ok: boolean; error?: string }> {
  try {
    const supabase = await serverSupabase(); const { data: { user } } = await supabase.auth.getUser();
    if (!user) return { ok: false, error: "Sign in to verify membership payments." };
    const context = await resolveClubOperationalContext(supabase, user.id, input.organisationId);
    if (!context || !(await context.repository.hasCapability(context.organisation.id, user.id, "membership_payments.verify")) || !(await context.repository.hasCapability(context.organisation.id, user.id, "memberships.assign"))) return { ok: false, error: "You don’t have permission to verify and activate membership payments." };
    if (input.verificationNote.trim().length < 8) return { ok: false, error: "Record how the payment evidence was verified." };
    const { error } = await supabase.rpc("club_verify_membership_counter_payment", { p_organisation_id: context.organisation.id, p_payment_id: input.paymentId, p_decision: input.decision, p_verification_note: input.verificationNote.trim() });
    if (error) return { ok: false, error: error.code === "42501" ? "Payment verification is not authorised." : "The payment could not be verified; no access was activated." };
    revalidatePath("/club/members", "layout"); return { ok: true };
  } catch { return { ok: false, error: "The payment could not be verified; no access was activated." }; }
}

export async function correctMembershipCounterPaymentAction(input: { organisationId: string; paymentId: string; correctionType: "reversed" | "evidence_correction_required"; reason: string }): Promise<{ ok: boolean; error?: string }> {
  try {
    const supabase = await serverSupabase(); const { data: { user } } = await supabase.auth.getUser();
    if (!user) return { ok: false, error: "Sign in to correct payment records." };
    const context = await resolveClubOperationalContext(supabase, user.id, input.organisationId);
    if (!context || !(await context.repository.hasCapability(context.organisation.id, user.id, "finance.manage"))) return { ok: false, error: "Financial correction permission is required." };
    if (input.reason.trim().length < 8) return { ok: false, error: "Record a clear correction reason." };
    const { error } = await supabase.rpc("club_correct_membership_counter_payment", { p_organisation_id: context.organisation.id, p_payment_id: input.paymentId, p_correction_type: input.correctionType, p_reason: input.reason.trim() });
    if (error) return { ok: false, error: error.code === "23505" ? "That correction is already recorded." : "The correction could not be recorded; original evidence was preserved." };
    revalidatePath("/club/payments/membership", "page"); return { ok: true };
  } catch { return { ok: false, error: "The correction could not be recorded; original evidence was preserved." }; }
}

export async function setFamilyContractTermsAction(input: { organisationId: string; membershipId: string; amountMinor: number; frequency: "weekly" | "monthly" | "quarterly" | "annual" | "other"; paidThroughDate?: string; billingState: "pending" | "active" | "paused" | "ended"; reason: string }): Promise<{ ok: boolean; error?: string }> {
  try {
    const supabase = await serverSupabase(); const { data: { user } } = await supabase.auth.getUser();
    if (!user) return { ok: false, error: "Sign in to manage Family contract terms." };
    const context = await resolveClubOperationalContext(supabase, user.id, input.organisationId);
    if (!context || !(await context.repository.hasCapability(context.organisation.id, user.id, "memberships.pricing_sensitive"))) return { ok: false, error: "Sensitive Family pricing permission is required." };
    if (!Number.isInteger(input.amountMinor) || input.amountMinor <= 0 || input.reason.trim().length < 8) return { ok: false, error: "Enter the agreed positive amount and a clear source-record note." };
    const { error } = await supabase.rpc("club_set_family_contract_terms", { p_organisation_id: context.organisation.id, p_membership_id: input.membershipId, p_amount_minor: input.amountMinor, p_currency: "GBP", p_frequency: input.frequency, p_paid_through_date: input.paidThroughDate || null, p_billing_state: input.billingState, p_reason: input.reason.trim() });
    if (error) return { ok: false, error: error.code === "42501" ? "Sensitive Family pricing permission is required." : "Family terms could not be saved; no billing or access was changed." };
    revalidatePath("/club/memberships", "page"); return { ok: true };
  } catch { return { ok: false, error: "Family terms could not be saved; no billing or access was changed." }; }
}

export async function saveLegacyMembershipReviewAction(input: { organisationId: string; importRowId: string; decision: Record<string, unknown> }): Promise<{ ok: boolean; error?: string }> {
  try {
    const client = await serverSupabase(); const { data: { user } } = await client.auth.getUser();
    if (!user) return { ok: false, error: "Sign in to review historical memberships." };
    const context = await resolveClubOperationalContext(client, user.id, input.organisationId);
    if (!context || !(await context.repository.hasCapability(input.organisationId, user.id, "members.import"))) return { ok: false, error: "Historical membership review is not permitted." };
    const { error } = await client.rpc("club_save_legacy_membership_review", { p_organisation_id: input.organisationId, p_import_row_id: input.importRowId, p_decision: input.decision });
    if (error) return { ok: false, error: error.code === "42501" ? "Historical membership review is not permitted." : "The review was not saved; no membership, billing or access was changed." };
    revalidatePath("/club/memberships"); revalidatePath("/club/members");
    return { ok: true };
  } catch { return { ok: false, error: "The review was not saved; no membership, billing or access was changed." }; }
}

export async function extendMembershipPaymentGraceAction(input: { organisationId: string; obligationId: string; newGraceExpiresAt: string; agreedPaymentDate?: string; reason: string; idempotencyKey: string }): Promise<{ ok: boolean; error?: string }> {
  try {
    const supabase = await serverSupabase();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return { ok: false, error: "Sign in to manage payment grace." };
    const context = await resolveClubOperationalContext(supabase, user.id, input.organisationId);
    if (!context || !(await context.repository.hasCapability(context.organisation.id, user.id, "payments.extend_grace"))) return { ok: false, error: "You don’t have permission to extend payment grace." };
    const expiry = Date.parse(input.newGraceExpiresAt);
    const reason = input.reason.trim();
    if (!Number.isFinite(expiry) || expiry <= Date.now() || reason.length < 8 || reason.length > 500 || !input.idempotencyKey) return { ok: false, error: "Choose a future grace expiry and record a clear reason." };
    const { error } = await supabase.rpc("club_extend_membership_payment_grace", { p_organisation_id: context.organisation.id, p_obligation_id: input.obligationId, p_new_grace_expires_at: new Date(expiry).toISOString(), p_agreed_payment_date: input.agreedPaymentDate ?? null, p_reason: reason, p_idempotency_key: input.idempotencyKey });
    if (error) {
      if (error.code === "42501") return { ok: false, error: "You don’t have permission to extend payment grace." };
      if (error.code === "P0002") return { ok: false, error: "That payment obligation is no longer available." };
      if (error.code === "23505") return { ok: false, error: "This extension was already recorded. Refresh the profile." };
      return { ok: false, error: error.message.includes("later than") ? "The new expiry must be later than the current grace expiry." : error.message.includes("eligible") ? "Only a failed or overdue unpaid obligation can be extended." : "Payment grace couldn’t be extended. Refresh and check the dates." };
    }
    revalidatePath("/club/members", "layout");
    return { ok: true };
  } catch {
    return { ok: false, error: "Payment grace couldn’t be extended." };
  }
}

export async function assignMembershipAction(input: { organisationId: string; productId: string; holderUserIds?: string[]; customerId?: string; startsAt: string; endsAt?: string; grantType?: "prepaid" | "complimentary"; grantReason?: string; idempotencyKey?: string }): Promise<ActionResult> {
  try {
    const supabase = await serverSupabase();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return { ok: false, error: "Sign in to manage memberships." };
    const context = await resolveClubOperationalContext(supabase, user.id, input.organisationId);
    if (!context || !(await context.repository.hasCapability(context.organisation.id, user.id, "memberships.assign"))) return { ok: false, error: "You don’t have permission to assign memberships." };
    const holders = [...new Set((input.holderUserIds ?? []).filter(Boolean))];
    if (!input.productId || (!holders.length && !input.customerId) || !/^\d{4}-\d{2}-\d{2}$/.test(input.startsAt) || !Number.isFinite(Date.parse(input.startsAt)) || (input.endsAt && (!/^\d{4}-\d{2}-\d{2}$/.test(input.endsAt) || !Number.isFinite(Date.parse(input.endsAt)) || Date.parse(input.endsAt) < Date.parse(input.startsAt)))) return { ok: false, error: "Check the membership details and dates." };
    const products = await context.repository.listProducts(context.organisation.id, true);
    const product = products.find(item => item.id === input.productId && item.organisationId === context.organisation.id && item.kind === "membership" && !item.archivedAt);
    if (!product) return { ok: false, error: "Choose an available membership or pass." };
    if (product.isLifetime && input.endsAt) return { ok: false, error: "Golden Ticket — Lifetime Membership cannot have an end date. Remove the end date and try again." };
    if (product.pricingOnRequest) return { ok: false, error: "Family Membership requires authorised negotiated contract terms before activation." };
    if (product.fixedTermValue && product.fixedTermUnit) {
      if (!input.grantType || !input.grantReason || input.grantReason.trim().length < 8) return { ok: false, error: "Choose prepaid or complimentary and record the evidence or approval reason." };
      if (product.priceMinor === 0 && input.grantType === "prepaid") return { ok: false, error: "A zero-priced product must be recorded as complimentary." };
      if (context.role !== "owner" && context.role !== "gym_admin") return { ok: false, error: "Only authorised management can issue prepaid or complimentary fixed-term memberships." };
      const { data, error } = await supabase.rpc("club_assign_fixed_term_membership", {
        p_organisation_id: context.organisation.id, p_product_id: product.id, p_customer_id: input.customerId ?? null,
        p_holder_user_ids: holders, p_starts_on: input.startsAt, p_expires_on: input.endsAt || null,
        p_grant_type: input.grantType, p_reason: input.grantReason.trim(), p_idempotency_key: input.idempotencyKey ?? crypto.randomUUID(),
      });
      if (error) return { ok: false, error: error.code === "42501" ? "Fixed-term membership issuance is not authorised for this account." : "The fixed-term membership could not be issued; no payment was taken." };
      const payload = data && typeof data === "object" ? data as { membership?: { id?: string } } : {};
      const membershipId = payload.membership?.id;
      if (!membershipId) return { ok: false, error: "The fixed-term membership response could not be verified." };
      revalidatePath(`/club/members?org=${encodeURIComponent(context.organisation.id)}`);
      if (holders[0]) revalidatePath(`/club/members/${encodeURIComponent(holders[0])}?org=${encodeURIComponent(context.organisation.id)}`);
      return { ok: true, membershipId: String(membershipId) };
    }
    if (requiresMadhouseProviderCheckout(context.organisation.slug, product)) return { ok: false, error: "Paid Madhouse memberships must use the joining checkout so card payment and Direct Debit setup are confirmed before activation." };
    const members = await context.repository.listMembers(context.organisation.id);
    if (holders.some(holder => !members.some(member => member.userId === holder && member.active))) return { ok: false, error: "Every holder must be an active organisation member." };
    if (input.customerId) {
      const customers = await context.repository.listCustomers(context.organisation.id);
      if (!customers.some(customer => customer.id === input.customerId)) return { ok: false, error: "Choose a person from this organisation." };
    }
    const start = new Date(input.startsAt); const derivedEnd = !input.endsAt && product.durationDays ? new Date(start.getTime() + product.durationDays * 86400000).toISOString() : input.endsAt ? new Date(input.endsAt).toISOString() : undefined;
    const result = await context.repository.assignMembership({ organisationId: context.organisation.id, productId: product.id, customerId: input.customerId, holderUserIds: holders, source: "staff_assignment", validity: { startsAt: start.toISOString(), ...(derivedEnd ? { endsAt: derivedEnd } : {}) }, idempotencyKey: input.idempotencyKey ?? crypto.randomUUID() });
    await context.repository.appendAuditEvent({ organisationId: context.organisation.id, action: "membership.assigned", targetType: "membership", targetId: result.membership.id });
    revalidatePath(`/club/members?org=${encodeURIComponent(context.organisation.id)}`);
    if (holders[0]) revalidatePath(`/club/members/${encodeURIComponent(holders[0])}?org=${encodeURIComponent(context.organisation.id)}`);
    return { ok: true, membershipId: result.membership.id };
  } catch (error) {
    console.error("[club-members] membership assignment failed", { operation: "assign_membership", code: error instanceof Error && "code" in error ? error.code : undefined });
    return { ok: false, error: "Membership couldn’t be assigned." };
  }
}

export async function linkClubCustomerAction(input: { organisationId: string; customerId: string; targetEmail: string; verificationMethod: "photo_id" | "membership_reference" | "in_person"; reason: string }): Promise<{ ok: boolean; error?: string }> {
  try {
    const supabase = await serverSupabase();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return { ok: false, error: "Sign in to link an account." };
    const context = await resolveClubOperationalContext(supabase, user.id, input.organisationId);
    if (!context || !(await context.repository.hasCapability(context.organisation.id, user.id, "members.link_account"))) return { ok: false, error: "You don’t have permission to link accounts." };
    if (!input.targetEmail.includes("@") || input.reason.trim().length < 8) return { ok: false, error: "Enter the member’s verified R12 email and how their identity was checked." };
    const { error } = await supabase.rpc("club_staff_link_member_account", { p_organisation_id: context.organisation.id, p_customer_id: input.customerId, p_target_email: input.targetEmail.trim(), p_verification_method: input.verificationMethod, p_reason: input.reason.trim() });
    if (error) return { ok: false, error: "The account could not be safely linked. Confirm the verified R12 email and that it is not linked elsewhere." };
    revalidatePath(`/club/members?org=${encodeURIComponent(context.organisation.id)}`);
    revalidatePath(`/club/members/customer/${encodeURIComponent(input.customerId)}?org=${encodeURIComponent(context.organisation.id)}`);
    return { ok: true };
  } catch {
    return { ok: false, error: "That account could not be linked." };
  }
}

export async function resendMemberActivationAction(input: { organisationId: string; customerId: string }): Promise<{ ok: boolean; error?: string }> {
  try {
    const supabase = await serverSupabase();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return { ok: false, error: "Sign in to resend an activation email." };
    const context = await resolveClubOperationalContext(supabase, user.id, input.organisationId);
    if (!context || !(await context.repository.hasCapability(context.organisation.id, user.id, "members.link_account"))) return { ok: false, error: "You don’t have permission to manage member account links." };
    const { error } = await supabase.rpc("club_resend_member_activation_notification", { p_organisation_id: context.organisation.id, p_customer_id: input.customerId });
    if (error) return { ok: false, error: "Activation could not be queued. Check that this person has an email and no linked R12 account." };
    nudgeNotificationWorker();
    revalidatePath(`/club/members/customer/${encodeURIComponent(input.customerId)}?org=${encodeURIComponent(context.organisation.id)}`);
    return { ok: true };
  } catch { return { ok: false, error: "Activation could not be queued." }; }
}

export async function verifyMemberPersonalEmailAction(input: { organisationId: string; customerId: string; email: string; method: "in_person" | "member_confirmed"; note: string }): Promise<{ ok: boolean; error?: string }> {
  try {
    const supabase = await serverSupabase();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return { ok: false, error: "Sign in to verify a member email." };
    const context = await resolveClubOperationalContext(supabase, user.id, input.organisationId);
    if (!context || !(await context.repository.hasCapability(context.organisation.id, user.id, "members.link_account"))) return { ok: false, error: "You don’t have permission to verify member emails." };
    if (!input.email.trim().includes("@") || input.note.trim().length < 8) return { ok: false, error: "Enter the member’s own email and how they confirmed control of it." };
    const { error } = await supabase.rpc("club_verify_member_personal_email", { p_organisation_id: context.organisation.id, p_customer_id: input.customerId, p_email: input.email.trim(), p_method: input.method, p_note: input.note.trim() });
    if (error) {
      const code = error.code || "unknown";
      if (code === "42501") return { ok: false, error: "You don’t have permission to verify this member’s email." };
      if (code === "23505") return { ok: false, error: "This address is currently assigned to another customer record. Confirm the current customer records before continuing." };
      if (code === "22023") return { ok: false, error: error.message };
      console.error("club_verify_member_personal_email failed", { code });
      return { ok: false, error: `Email verification failed (${code}). Ask an administrator to check the database error logs.` };
    }
    revalidatePath(`/club/members/customer/${encodeURIComponent(input.customerId)}?org=${encodeURIComponent(context.organisation.id)}`);
    revalidatePath(`/club/members/import?org=${encodeURIComponent(context.organisation.id)}`);
    return { ok: true };
  } catch { return { ok: false, error: "Email verification could not be recorded." }; }
}

export async function endMembershipAction(input: { organisationId: string; membershipId: string; effectiveAt?: string; status?: "cancelled" | "expired"; reason: string }): Promise<ActionResult> {
  try {
    const supabase = await serverSupabase(); const { data: { user } } = await supabase.auth.getUser();
    if (!user) return { ok: false, error: "Sign in to manage memberships." };
    const context = await resolveClubOperationalContext(supabase, user.id, input.organisationId);
    if (!context || !(await context.repository.hasCapability(context.organisation.id, user.id, "memberships.assign"))) return { ok: false, error: "You don’t have permission to end memberships." };
    const effectiveAt = input.effectiveAt ? Date.parse(input.effectiveAt) : Date.now();
    if (!Number.isFinite(effectiveAt) || input.reason.trim().length < 8 || input.reason.trim().length > 500) return { ok: false, error: "Choose a valid end date and record a reason of at least eight characters." };
    if (effectiveAt <= Date.now() && !(await context.repository.hasCapability(context.organisation.id, user.id, "memberships.end_immediately"))) return { ok: false, error: "You don’t have permission to end memberships immediately." };
    const membership = await context.repository.endMembership({ organisationId: context.organisation.id, membershipId: input.membershipId, effectiveAt: input.effectiveAt, status: input.status, reason: input.reason.trim() });
    await context.repository.appendAuditEvent({ organisationId: context.organisation.id, action: "membership.end_requested", targetType: "membership", targetId: membership.id, reason: input.reason.trim() });
    revalidatePath(`/club/members?org=${encodeURIComponent(context.organisation.id)}`);
    return { ok: true, membershipId: membership.id };
  } catch (error) { console.error("[club-members] membership end failed", { operation: "end_membership" }); return { ok: false, error: "Membership couldn’t be ended." }; }
}

export async function setMembershipAccessStatusAction(input: { organisationId: string; membershipId: string; status: "active" | "paused"; reason: string }): Promise<ActionResult> {
  try {
    const supabase = await serverSupabase();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return { ok: false, error: "Sign in to change membership access." };
    const context = await resolveClubOperationalContext(supabase, user.id, input.organisationId);
    if (!context || !(await context.repository.hasCapability(context.organisation.id, user.id, "memberships.end_immediately"))) return { ok: false, error: "You don’t have permission to pause or reactivate membership access." };
    const reason = input.reason.trim();
    if (reason.length < 3 || reason.length > 500) return { ok: false, error: "Add a short reason for this access change." };
    const { error } = await supabase.rpc("club_set_membership_access_status", { p_organisation_id: context.organisation.id, p_membership_id: input.membershipId, p_status: input.status, p_reason: reason });
    if (error) {
      if (error.code === "42501") return { ok: false, error: "You don’t have permission to change this membership’s access." };
      if (error.code === "P0002") return { ok: false, error: "Membership not found in this organisation." };
      if (error.code === "22023") return { ok: false, error: error.message.includes("expired") ? "This membership has expired and cannot be reactivated." : error.message.includes("not started") ? "This membership has not started yet." : "This membership can’t be changed to that access state." };
      return { ok: false, error: "Membership access couldn’t be updated." };
    }
    revalidatePath(`/club/members?org=${encodeURIComponent(context.organisation.id)}`);
    return { ok: true, membershipId: input.membershipId };
  } catch {
    return { ok: false, error: "Membership access couldn’t be updated." };
  }
}

export async function setMembershipHouseholdMemberAction(input: { organisationId: string; membershipId: string; customerId: string; action: "add" | "remove"; reason: string; coverageRole: "adult" | "child" | "other" }): Promise<{ ok: boolean; error?: string }> {
  try {
    const supabase = await serverSupabase();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return { ok: false, error: "Sign in to update household membership." };
    const context = await resolveClubOperationalContext(supabase, user.id, input.organisationId);
    if (!context || !(await context.repository.hasCapability(context.organisation.id, user.id, "memberships.assign"))) return { ok: false, error: "You don’t have permission to change membership holders." };
    const reason = input.reason.trim();
    if (reason.length < 3 || reason.length > 500) return { ok: false, error: "Add a short reason for this family-membership change." };
    const { error } = await supabase.rpc("club_set_membership_household_member", { p_organisation_id: context.organisation.id, p_membership_id: input.membershipId, p_customer_id: input.customerId, p_action: input.action, p_reason: reason, p_coverage_role: input.coverageRole });
    if (error) {
      if (error.code === "42501") return { ok: false, error: "You don’t have permission to change membership holders." };
      if (error.code === "P0002") return { ok: false, error: "The membership or person could not be found in this organisation." };
      if (error.code === "23505") return { ok: false, error: "That person is already included in this membership." };
      if (error.code === "22023") return { ok: false, error: error.message.includes("billing contact") ? "Resolve the recorded billing contact before removing this person." : error.message.includes("at least one holder") ? "A membership must keep at least one holder." : "That family-membership change can’t be completed." };
      return { ok: false, error: "Membership holders couldn’t be updated." };
    }
    revalidatePath(`/club/members?org=${encodeURIComponent(context.organisation.id)}`);
    return { ok: true };
  } catch {
    return { ok: false, error: "Membership holders couldn’t be updated." };
  }
}

export async function verifyMembershipEligibilityAction(input: { organisationId: string; joinRequestId: string; status: "approved" | "rejected"; evidenceNote: string }): Promise<{ ok: boolean; error: string }> {
  try {
    const supabase = await serverSupabase();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return { ok: false, error: "Sign in to verify membership eligibility." };
    const context = await resolveClubOperationalContext(supabase, user.id, input.organisationId);
    if (!context || !(await context.repository.hasCapability(context.organisation.id, user.id, "memberships.assign"))) return { ok: false, error: "You don’t have permission to verify membership eligibility." };
    const evidenceNote = input.evidenceNote.trim();
    if (evidenceNote.length < 3 || evidenceNote.length > 500) return { ok: false, error: "Record a short evidence note before saving." };
    const { error } = await supabase.rpc("club_verify_membership_eligibility", { p_organisation_id: context.organisation.id, p_join_request_id: input.joinRequestId, p_status: input.status, p_evidence_note: evidenceNote });
    if (error) return { ok: false, error: error.code === "42501" ? "You don’t have permission to verify membership eligibility." : error.code === "P0002" ? "This joining request can no longer be verified." : "Eligibility verification couldn’t be saved." };
    revalidatePath(`/club/members?org=${encodeURIComponent(context.organisation.id)}`);
    return { ok: true, error: "" };
  } catch {
    return { ok: false, error: "Eligibility verification couldn’t be saved." };
  }
}

export async function createClubCustomerAction(input: { organisationId: string; displayName: string; email?: string; phone?: string }): Promise<{ ok: true; customerId: string } | { ok: false; error: string }> {
  try {
    const supabase = await serverSupabase();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return { ok: false, error: "Sign in to add a person." };
    const context = await resolveClubOperationalContext(supabase, user.id, input.organisationId);
    if (!context || !(await context.repository.hasCapability(context.organisation.id, user.id, "members.create"))) return { ok: false, error: "You don’t have permission to add people." };
    const details = normalizeStaffCustomerInput(input);
    if (!details.ok) return { ok: false, error: details.error };
    const existing = await context.repository.listCustomers(context.organisation.id);
    if (details.email && existing.some(customer => customer.email && customer.email.toLowerCase() === details.email)) return { ok: false, error: "A person with that email is already in this organisation." };
    const customer = await context.repository.createCustomer({ organisationId: context.organisation.id, displayName: details.displayName, ...(details.email ? { email: details.email } : {}), ...(details.phone ? { phone: details.phone } : {}), status: "guest" });
    await context.repository.appendAuditEvent({ organisationId: context.organisation.id, action: "person.created", targetType: "customer", targetId: customer.id });
    revalidatePath(`/club/members?org=${encodeURIComponent(context.organisation.id)}`);
    return { ok: true, customerId: customer.id };
  } catch (error) {
    console.error("[club-members] customer creation failed", { operation: "create_customer", code: error instanceof Error && "code" in error ? error.code : undefined });
    if (error instanceof Error && "code" in error && error.code === "INVALID") return { ok: false, error: "A person with that email is already in this organisation." };
    return { ok: false, error: "Person couldn’t be added." };
  }
}

export async function updateClubCustomerProfileAction(input: { organisationId: string; customerId: string; displayName: string; email: string; phone: string; addressLine1: string; addressLine2: string; townCity: string; postcode: string; dateOfBirth: string; homeLocationId: string; reason: string }): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const supabase = await serverSupabase();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return { ok: false, error: "Sign in to update member details." };
    const context = await resolveClubOperationalContext(supabase, user.id, input.organisationId);
    if (!context || !(await context.repository.hasCapability(context.organisation.id, user.id, "members.create"))) return { ok: false, error: "You don’t have permission to edit member details." };
    const name = input.displayName.trim();
    if (!name || name.length > 160 || input.reason.trim().length < 3 || input.reason.trim().length > 500) return { ok: false, error: "Enter a name and a short reason for the change." };
    const { error } = await supabase.rpc("club_update_customer_profile_details", {
      p_organisation_id: context.organisation.id, p_customer_id: input.customerId, p_display_name: name,
      p_email: input.email.trim() || null, p_phone: input.phone.trim() || null,
      p_address_line_1: input.addressLine1.trim() || null, p_address_line_2: input.addressLine2.trim() || null,
      p_town_city: input.townCity.trim() || null, p_postcode: input.postcode.trim() || null,
      p_date_of_birth: input.dateOfBirth || null, p_home_location_id: input.homeLocationId || null,
      p_reason: input.reason.trim(),
    });
    if (error) return { ok: false, error: error.code === "42501" ? "You aren’t authorised to update this member record." : "Member details could not be saved. Check the information and try again." };
    revalidatePath(`/club/members/customer/${encodeURIComponent(input.customerId)}`);
    revalidatePath("/club/members", "page");
    return { ok: true };
  } catch { return { ok: false, error: "Member details could not be saved." }; }
}

export async function updateClubMembershipAction(input: { organisationId: string; customerId: string; membershipId: string; productId: string; status: "active" | "paused" | "expired"; startsOn: string; endsOn: string; reason: string }): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const supabase = await serverSupabase();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return { ok: false, error: "Sign in to manage memberships." };
    const context = await resolveClubOperationalContext(supabase, user.id, input.organisationId);
    if (!context || !(await context.repository.hasCapability(context.organisation.id, user.id, "memberships.manage"))) return { ok: false, error: "You don’t have permission to manage memberships." };
    if (!input.startsOn || input.reason.trim().length < 8 || !["active", "paused", "expired"].includes(input.status)) return { ok: false, error: "Enter the membership dates and a clear reason." };
    const { error } = await supabase.rpc("club_update_manual_membership", {
      p_organisation_id: context.organisation.id, p_membership_id: input.membershipId,
      p_product_id: input.productId, p_status: input.status, p_starts_on: input.startsOn,
      p_ends_on: input.endsOn || null, p_reason: input.reason.trim(),
    });
    if (error) {
      console.warn("[club-membership] manual update RPC rejected", { code: error.code ?? "unknown", operation: "club_update_manual_membership" });
      return { ok: false, error: error.code === "55000" ? "This membership has provider, payment, household, or used-benefit controls. Use the payment record or shared-household workflow; existing billing was not changed." : error.code === "42501" ? "You aren’t authorised to change this membership." : error.code === "22023" ? "Check the selected product, membership status, and UK dates. No billing arrangement was changed." : "Membership changes could not be saved. No billing arrangement was changed." };
    }
    revalidatePath(`/club/members/customer/${encodeURIComponent(input.customerId)}`);
    revalidatePath("/club/members", "page");
    revalidatePath("/club/membership-billing", "page");
    return { ok: true };
  } catch { return { ok: false, error: "Membership changes could not be saved." }; }
}

export async function createSharedMembershipAction(input: { organisationId: string; productId: string; payerCustomerId: string; additionalHolders: Array<{ customerId: string; coverageRole: "adult" | "child" | "other" }>; startsOn: string; paidThroughDate: string; amountMinor: number; frequency: "weekly" | "monthly" | "quarterly" | "annual" | "other"; reason: string; idempotencyKey: string }): Promise<{ ok: true; membershipId: string } | { ok: false; error: string }> {
  try {
    const supabase = await serverSupabase();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return { ok: false, error: "Sign in to create a household membership." };
    const context = await resolveClubOperationalContext(supabase, user.id, input.organisationId);
    if (!context || !(await context.repository.hasCapability(context.organisation.id, user.id, "memberships.assign"))) return { ok: false, error: "You don’t have permission to create this membership." };
    if (!/^\d{4}-\d{2}-\d{2}$/.test(input.startsOn) || !/^\d{4}-\d{2}-\d{2}$/.test(input.paidThroughDate) || input.paidThroughDate < input.startsOn || !Number.isSafeInteger(input.amountMinor) || input.amountMinor < 1 || input.reason.trim().length < 8 || !input.idempotencyKey) return { ok: false, error: "Check the dates, agreed amount, covered people and source note." };
    const product = (await context.repository.listProducts(context.organisation.id, true)).find(item => item.id === input.productId && item.kind === "membership");
    if (!product || !membershipSupportsSharedProduct(product.name)) return { ok: false, error: "Choose an available Couples or Family membership." };
    if (product.name === "Family Membership" && !(await context.repository.hasCapability(context.organisation.id, user.id, "memberships.pricing_sensitive"))) return { ok: false, error: "Sensitive Family pricing permission is required." };
    const { data, error } = await supabase.rpc("club_create_staff_shared_membership", {
      p_organisation_id: context.organisation.id, p_product_id: product.id, p_payer_customer_id: input.payerCustomerId,
      p_additional_holders: input.additionalHolders.map(holder => ({ customer_id: holder.customerId, coverage_role: holder.coverageRole })),
      p_starts_on: input.startsOn, p_paid_through_date: input.paidThroughDate, p_amount_minor: input.amountMinor,
      p_frequency: input.frequency, p_reason: input.reason.trim(), p_idempotency_key: input.idempotencyKey,
    });
    if (error || !data || typeof data !== "object" || !("membership_id" in data)) return { ok: false, error: error?.code === "23505" ? "This person already has current membership coverage. Open the existing contract to manage its household." : error?.code === "42501" ? "You don’t have permission to create this household contract." : "The household membership could not be saved. No payment or collection was created." };
    const membershipId = String((data as { membership_id: unknown }).membership_id);
    revalidatePath("/club/members", "page");
    for (const customerId of [input.payerCustomerId, ...input.additionalHolders.map(holder => holder.customerId)]) revalidatePath(`/club/members/customer/${encodeURIComponent(customerId)}`);
    return { ok: true, membershipId };
  } catch { return { ok: false, error: "The household membership could not be saved. No payment or collection was created." }; }
}

function membershipSupportsSharedProduct(name: string) { return name === "Couples Membership" || name === "Family Membership"; }

export async function convertMembershipToSharedAction(input: { organisationId: string; membershipId: string; productId: string; payerCustomerId: string; additionalCustomerId: string; coverageRole: "adult" | "child" | "other"; amountMinor: number; frequency: "weekly" | "monthly" | "quarterly" | "annual" | "other"; reason: string }): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const supabase = await serverSupabase();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return { ok: false, error: "Sign in to manage this membership." };
    const context = await resolveClubOperationalContext(supabase, user.id, input.organisationId);
    if (!context || !(await context.repository.hasCapability(context.organisation.id, user.id, "memberships.manage"))
      || !(await context.repository.hasCapability(context.organisation.id, user.id, "memberships.assign"))) return { ok: false, error: "You don’t have permission to manage shared membership terms." };
    if (!input.reason.trim() || input.reason.trim().length < 8 || input.payerCustomerId === input.additionalCustomerId) return { ok: false, error: "Choose a responsible payer, another existing member, and a clear reason." };
    if (!Number.isSafeInteger(input.amountMinor) || input.amountMinor <= 0) return { ok: false, error: "Enter the agreed household amount." };
    const product = (await context.repository.listProducts(context.organisation.id, true)).find(item => item.id === input.productId && membershipSupportsSharedProduct(item.name));
    if (!product || (product.name === "Family Membership" && !(await context.repository.hasCapability(context.organisation.id, user.id, "memberships.pricing_sensitive")))) return { ok: false, error: "Choose a current shared membership with the required pricing permission." };
    const { error } = await supabase.rpc("club_convert_membership_to_shared_with_terms", { p_organisation_id: context.organisation.id,
      p_membership_id: input.membershipId, p_product_id: input.productId, p_payer_customer_id: input.payerCustomerId,
      p_additional_customer_id: input.additionalCustomerId, p_coverage_role: input.coverageRole, p_amount_minor: input.amountMinor,
      p_frequency: input.frequency, p_reason: input.reason.trim() });
    if (error) return { ok: false, error: error.code === "55000" ? "This contract has payment or entitlement history that needs review before household conversion. Existing billing was not changed." : error.code === "42501" ? "You aren’t authorised to convert this membership." : "The household conversion could not be saved. Existing billing and membership records were preserved." };
    revalidatePath(`/club/members/customer/${encodeURIComponent(input.payerCustomerId)}`);
    revalidatePath("/club/members", "page");
    return { ok: true };
  } catch { return { ok: false, error: "The household conversion could not be saved. Existing billing was not changed." }; }
}

export async function changeSharedMembershipProductAction(input: { organisationId: string; membershipId: string; productId: string; amountMinor: number; frequency: "weekly" | "monthly" | "quarterly" | "annual" | "other"; reason: string }): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const supabase = await serverSupabase();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return { ok: false, error: "Sign in to update the household contract." };
    const context = await resolveClubOperationalContext(supabase, user.id, input.organisationId);
    if (!context || !(await context.repository.hasCapability(context.organisation.id, user.id, "memberships.manage")) || !(await context.repository.hasCapability(context.organisation.id, user.id, "memberships.assign")) || !(await context.repository.hasCapability(context.organisation.id, user.id, "memberships.pricing_sensitive"))) return { ok: false, error: "Authorised household pricing permission is required." };
    if (!Number.isSafeInteger(input.amountMinor) || input.amountMinor <= 0 || input.reason.trim().length < 8) return { ok: false, error: "Enter the agreed amount and a clear reason." };
    const { error } = await supabase.rpc("club_change_shared_membership_product", { p_organisation_id: context.organisation.id, p_membership_id: input.membershipId, p_product_id: input.productId, p_amount_minor: input.amountMinor, p_frequency: input.frequency, p_reason: input.reason.trim() });
    if (error) return { ok: false, error: error.code === "42501" ? "You don’t have permission to change this household contract." : error.code === "55000" ? "This contract has payment or benefit history that needs individual review. Nothing was changed." : "The contract type could not be changed. Existing dates and collection arrangements were preserved." };
    revalidatePath("/club/members", "layout");
    revalidatePath("/club/memberships", "page");
    return { ok: true };
  } catch { return { ok: false, error: "The contract type could not be changed. Existing dates and collection arrangements were preserved." }; }
}

export async function changeSharedMembershipResponsiblePayerAction(input: { organisationId: string; membershipId: string; payerCustomerId: string; reason: string }): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const supabase = await serverSupabase();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return { ok: false, error: "Sign in to change the household payer." };
    const context = await resolveClubOperationalContext(supabase, user.id, input.organisationId);
    if (!context || !(await context.repository.hasCapability(context.organisation.id, user.id, "memberships.manage"))
      || !(await context.repository.hasCapability(context.organisation.id, user.id, "memberships.assign"))) return { ok: false, error: "You don’t have permission to change the household payer." };
    if (!input.membershipId || !input.payerCustomerId || input.reason.trim().length < 8 || input.reason.trim().length > 500) return { ok: false, error: "Choose a covered payer and enter a clear reason." };
    const { error } = await supabase.rpc("club_change_shared_membership_responsible_payer", {
      p_organisation_id: context.organisation.id, p_membership_id: input.membershipId,
      p_payer_customer_id: input.payerCustomerId, p_reason: input.reason.trim(),
    });
    if (error) return { ok: false, error: error.code === "42501" ? "You don’t have permission to change the household payer." : error.code === "55000" ? error.message : "The household payer was not changed. No payment arrangement or membership access was altered." };
    revalidatePath("/club/members", "layout");
    revalidatePath("/club/memberships", "page");
    return { ok: true };
  } catch { return { ok: false, error: "The household payer was not changed. No payment arrangement or membership access was altered." }; }
}

export async function convertSharedMembershipToIndividualAction(input: { organisationId: string; membershipId: string; productId: string; reason: string }): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const supabase = await serverSupabase();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return { ok: false, error: "Sign in to change this membership." };
    const context = await resolveClubOperationalContext(supabase, user.id, input.organisationId);
    if (!context || !(await context.repository.hasCapability(context.organisation.id, user.id, "memberships.manage")) || !(await context.repository.hasCapability(context.organisation.id, user.id, "memberships.assign"))) return { ok: false, error: "You don’t have permission to change this membership." };
    if (input.reason.trim().length < 8) return { ok: false, error: "Add a clear reason for the contract change." };
    const { error } = await supabase.rpc("club_convert_shared_membership_to_individual", { p_organisation_id: context.organisation.id, p_membership_id: input.membershipId, p_product_id: input.productId, p_reason: input.reason.trim() });
    if (error) return { ok: false, error: error.code === "55000" ? "Resolve the household payer or used-benefit issue first. No collection or access was changed." : error.code === "22023" ? "Remove everyone except the responsible payer and choose a current individual membership product." : "The individual membership could not be saved. Existing dates and provider arrangements were preserved." };
    revalidatePath("/club/members", "layout");
    revalidatePath("/club/memberships", "page");
    return { ok: true };
  } catch { return { ok: false, error: "The individual membership could not be saved. Existing dates and provider arrangements were preserved." }; }
}

export async function searchMembershipHouseholdCandidatesAction(input: { organisationId: string; membershipId: string; query: string }): Promise<{ ok: true; candidates: Array<{ id: string; displayName: string; email?: string; memberReference?: string; dateOfBirth?: string }> } | { ok: false; error: string }> {
  try {
    const supabase = await serverSupabase();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return { ok: false, error: "Sign in to search members." };
    const context = await resolveClubOperationalContext(supabase, user.id, input.organisationId);
    const query = input.query.trim();
    if (!context || !(await context.repository.hasCapability(context.organisation.id, user.id, "memberships.assign"))) return { ok: false, error: "You don’t have permission to manage household members." };
    if (query.length < 2 || query.length > 100) return { ok: false, error: "Enter at least two characters to search." };
    const { data, error } = await supabase.rpc("club_search_membership_household_candidates", { p_organisation_id: context.organisation.id, p_membership_id: input.membershipId, p_query: query, p_limit: 20 });
    const searched = error ? await supabase.rpc("club_search_membership_conversion_candidates", { p_organisation_id: context.organisation.id, p_membership_id: input.membershipId, p_query: query, p_limit: 20 }) : { data, error: null };
    if (searched.error) return { ok: false, error: "Member search is unavailable. No membership was changed." };
    const rows = Array.isArray(searched.data) ? searched.data : [];
    return { ok: true, candidates: rows.flatMap(value => {
      if (!value || typeof value !== "object") return [];
      const row = value as Record<string, unknown>;
      if (typeof row.customerId !== "string" || typeof row.displayName !== "string") return [];
      return [{ id: row.customerId, displayName: row.displayName, ...(typeof row.email === "string" ? { email: row.email } : {}), ...(typeof row.memberReference === "string" ? { memberReference: row.memberReference } : {}), ...(typeof row.dateOfBirth === "string" ? { dateOfBirth: row.dateOfBirth } : {}) }];
    }) };
  } catch { return { ok: false, error: "Member search is unavailable. No membership was changed." }; }
}

export async function updateMembershipHouseholdRoleAction(input: { organisationId: string; membershipId: string; customerId: string; coverageRole: "adult" | "child" | "other"; reason: string }): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const supabase = await serverSupabase();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return { ok: false, error: "Sign in to update the household." };
    const context = await resolveClubOperationalContext(supabase, user.id, input.organisationId);
    const reason = input.reason.trim();
    if (!context || !(await context.repository.hasCapability(context.organisation.id, user.id, "memberships.assign"))) return { ok: false, error: "You don’t have permission to update household members." };
    if (reason.length < 3 || reason.length > 500) return { ok: false, error: "Add a short reason for the classification change." };
    const { error } = await supabase.rpc("club_set_membership_household_member", { p_organisation_id: context.organisation.id, p_membership_id: input.membershipId, p_customer_id: input.customerId, p_action: "update_role", p_reason: reason, p_coverage_role: input.coverageRole });
    if (error) return { ok: false, error: error.code === "42501" ? "You aren’t authorised to update this household." : "The household classification could not be saved. No payment or membership terms were changed." };
    revalidatePath(`/club/members/customer/${encodeURIComponent(input.customerId)}`);
    revalidatePath("/club/members", "page");
    return { ok: true };
  } catch { return { ok: false, error: "The household classification could not be saved." }; }
}

export async function recordExistingMembershipCashPaymentAction(input: { organisationId: string; customerId: string; membershipId: string; locationId: string; amountMinor: number; receiptDate: string; periodStart: string; periodEnd: string; paidThrough: string; note: string; idempotencyKey: string }): Promise<{ ok: true; paidThrough: string } | { ok: false; error: string }> {
  try {
    const supabase = await serverSupabase();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return { ok: false, error: "Sign in to record cash." };
    const context = await resolveClubOperationalContext(supabase, user.id, input.organisationId);
    if (!context || context.role !== "owner" && context.role !== "gym_admin"
      || !(await context.repository.hasCapability(context.organisation.id, user.id, "memberships.manage"))
      || !(await context.repository.hasCapability(context.organisation.id, user.id, "payments.record_cash"))) return { ok: false, error: "Only authorised management can record membership cash." };
    if (!Number.isSafeInteger(input.amountMinor) || input.amountMinor <= 0 || input.note.trim().length < 8
      || !/^\d{4}-\d{2}-\d{2}$/.test(input.receiptDate) || !/^\d{4}-\d{2}-\d{2}$/.test(input.periodStart)
      || !/^\d{4}-\d{2}-\d{2}$/.test(input.periodEnd) || !/^\d{4}-\d{2}-\d{2}$/.test(input.paidThrough)
      || input.periodEnd < input.periodStart || input.paidThrough !== input.periodEnd) return { ok: false, error: "Enter a valid cash amount, received date and matching covered period." };
    const { data, error } = await supabase.rpc("club_record_existing_membership_cash_payment", {
      p_organisation_id: context.organisation.id, p_customer_id: input.customerId, p_membership_id: input.membershipId,
      p_location_id: input.locationId, p_amount_minor: input.amountMinor, p_receipt_date: input.receiptDate,
      p_period_start: input.periodStart, p_period_end: input.periodEnd, p_paid_through: input.paidThrough,
      p_note: input.note.trim(), p_idempotency_key: input.idempotencyKey,
    });
    if (error) return { ok: false, error: error.code === "55000" ? "This membership has provider, household or unpaid-payment controls. Reconcile those records before taking cash." : error.code === "42501" ? "This venue or payment is not authorised." : "Cash could not be recorded. No payment or membership change was saved." };
    revalidatePath(`/club/members/customer/${encodeURIComponent(input.customerId)}`);
    revalidatePath("/club/payments/cash-collections", "page");
    revalidatePath("/club/payments/membership", "page");
    return { ok: true, paidThrough: String((data as { paid_through_date?: string } | null)?.paid_through_date ?? input.paidThrough) };
  } catch { return { ok: false, error: "Cash could not be recorded." }; }
}

export async function recordManualMembershipPaymentAllocationAction(input: {
  organisationId: string; customerId: string; membershipId: string; locationId: string;
  method: "cash" | "bank_transfer" | "external_card"; amountMinor: number; receiptAmountMinor: number;
  receiptDate: string; periodStart: string; periodEnd: string; externalReference: string;
  note: string; idempotencyKey: string; existingReceiptId?: string;
}): Promise<{ ok: true; paidThrough: string; receiptId?: string; alreadyRecorded?: boolean } | { ok: false; error: string }> {
  try {
    const supabase = await serverSupabase();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return { ok: false, error: "Sign in to record a membership payment." };
    const context = await resolveClubOperationalContext(supabase, user.id, input.organisationId);
    if (!context || !["owner", "gym_admin"].includes(context.role)
      || !(await context.repository.hasCapability(context.organisation.id, user.id, "memberships.manage"))
      || !(await context.repository.hasCapability(context.organisation.id, user.id, "payments.record_cash"))) {
      return { ok: false, error: "Only authorised management can record received membership payments." };
    }
    const validDate = (value: string) => {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
      const parsed = new Date(`${value}T12:00:00.000Z`);
      return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
    };
    if (!input.customerId || !input.membershipId || !input.locationId || !["cash", "bank_transfer", "external_card"].includes(input.method)
      || !Number.isSafeInteger(input.amountMinor) || input.amountMinor < 1
      || !Number.isSafeInteger(input.receiptAmountMinor) || input.receiptAmountMinor < input.amountMinor
      || (input.method === "cash" && input.receiptAmountMinor !== input.amountMinor)
      || !validDate(input.receiptDate) || !validDate(input.periodStart) || !validDate(input.periodEnd)
      || input.periodEnd < input.periodStart
      || input.note.trim().length < 8 || input.note.trim().length > 500
      || input.idempotencyKey.trim().length < 8 || input.idempotencyKey.trim().length > 200) {
      return { ok: false, error: "Enter the amount received, actual payment date, membership period and required evidence." };
    }
    const { data, error } = await supabase.rpc("club_record_manual_membership_payment_allocation", {
      p_organisation_id: context.organisation.id, p_customer_id: input.customerId, p_membership_id: input.membershipId,
      p_location_id: input.locationId, p_method: input.method, p_amount_minor: input.amountMinor,
      p_receipt_amount_minor: input.receiptAmountMinor, p_receipt_date: input.receiptDate,
      p_period_start: input.periodStart, p_period_end: input.periodEnd,
      p_external_reference: input.externalReference.trim() || null, p_note: input.note.trim(),
      p_idempotency_key: input.idempotencyKey.trim(),
      p_existing_receipt_id: input.existingReceiptId ?? null,
    });
    if (error) {
      if (error.code === "23505") return { ok: false, error: "This membership period already has a payment, or the receipt balance changed. Refresh the profile and select the existing receipt to allocate its remaining balance." };
      if (error.code === "42501") return { ok: false, error: "This membership payment or venue is not authorised." };
      if (error.code === "55000") return { ok: false, error: "Use the existing billing or household payment workflow. No external collection was changed." };
      if (error.code === "22023") return { ok: false, error: error.message };
      return { ok: false, error: "Payment could not be recorded. No payment or membership change was saved." };
    }
    revalidatePath("/club/members", "layout");
    revalidatePath(`/club/members/customer/${encodeURIComponent(input.customerId)}`);
    const result = data && typeof data === "object" ? data as { paid_through_date?: unknown; receipt_id?: unknown; status?: unknown } : {};
    return { ok: true, paidThrough: String(result.paid_through_date ?? input.periodEnd), receiptId: result.receipt_id ? String(result.receipt_id) : undefined, alreadyRecorded: result.status === "already_recorded" };
  } catch {
    return { ok: false, error: "Payment could not be recorded." };
  }
}

export async function saveMemberStaffNoteAction(input: { organisationId: string; customerId: string; noteId?: string; category: "general" | "membership" | "payment" | "access" | "follow_up"; body: string; pinned: boolean }): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const supabase = await serverSupabase();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return { ok: false, error: "Sign in to manage staff notes." };
    const context = await resolveClubOperationalContext(supabase, user.id, input.organisationId);
    if (!context || !["owner", "gym_admin", "gym_staff", "trainer"].includes(context.role)
      || !(await context.repository.hasCapability(context.organisation.id, user.id, "memberships.manage"))) {
      return { ok: false, error: "You are not authorised to manage staff notes." };
    }
    if (!input.customerId || input.body.trim().length < 1 || input.body.trim().length > 4000) return { ok: false, error: "Enter a staff note of up to 4,000 characters." };
    const { error } = await supabase.rpc("club_save_member_staff_note", {
      p_organisation_id: context.organisation.id, p_customer_id: input.customerId, p_note_id: input.noteId ?? null,
      p_category: input.category, p_body: input.body.trim(), p_pinned: input.pinned,
    });
    if (error) return { ok: false, error: "The staff note could not be saved. No note change was recorded." };
    revalidatePath("/club/members", "layout");
    revalidatePath(`/club/members/customer/${encodeURIComponent(input.customerId)}`);
    return { ok: true };
  } catch { return { ok: false, error: "The staff note could not be saved." }; }
}

export async function confirmMadhouseCashPayerAction(input: { organisationId: string; membershipId: string; customerId: string; reason: string }): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const supabase = await serverSupabase();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return { ok: false, error: "Sign in with authorised Club access." };
    const context = await resolveClubOperationalContext(supabase, user.id, input.organisationId);
    if (!context || context.organisation.slug !== "madhouse-gym" || !(await context.repository.hasCapability(context.organisation.id, user.id, "payments.record_cash"))) return { ok: false, error: "Cash payer confirmation is not authorised." };
    if (![input.membershipId, input.customerId].every(value => /^[0-9a-f-]{36}$/i.test(value)) || input.reason.trim().length < 8 || input.reason.trim().length > 500) return { ok: false, error: "Enter a clear reason for confirming this cash payer." };
    const { error } = await supabase.rpc("club_confirm_madhouse_cash_payer", { p_organisation_id: context.organisation.id, p_membership_id: input.membershipId, p_customer_id: input.customerId, p_reason: input.reason.trim() });
    if (error) return { ok: false, error: error.message.includes("live Stripe") ? "A live Stripe or GoCardless arrangement needs review before changing the expected payment method." : "Cash payer could not be confirmed. Existing payment arrangements were not changed." };
    revalidatePath("/club/members", "layout");
    revalidatePath(`/club/members/customer/${encodeURIComponent(input.customerId)}`);
    return { ok: true };
  } catch { return { ok: false, error: "Cash payer could not be confirmed. No external arrangement was changed." }; }
}

export async function confirmMadhouseExpectedPaymentMethodAction(input: { organisationId: string; membershipId: string; customerId: string; method: "cash" | "in_gym_card"; reason: string }): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const supabase = await serverSupabase(); const { data: { user } } = await supabase.auth.getUser();
    if (!user) return { ok: false, error: "Sign in to confirm the expected payment method." };
    const context = await resolveClubOperationalContext(supabase, user.id, input.organisationId);
    if (!context || context.organisation.slug !== "madhouse-gym" || !(await context.repository.hasCapability(context.organisation.id, user.id, "payments.record_cash"))) return { ok: false, error: "Payment method confirmation is not authorised." };
    if (![input.membershipId,input.customerId].every(value=>/^[0-9a-f-]{36}$/i.test(value)) || !["cash","in_gym_card"].includes(input.method) || input.reason.trim().length<8 || input.reason.trim().length>500) return { ok: false, error: "Choose a valid method and enter the confirmation evidence." };
    const { error } = await supabase.rpc("club_confirm_madhouse_expected_payment_method",{p_organisation_id:context.organisation.id,p_membership_id:input.membershipId,p_customer_id:input.customerId,p_expected_method:input.method,p_reason:input.reason.trim()});
    if (error) return { ok:false,error:error.code==="55000"?"A current provider arrangement needs review before changing the expected method.":"Payment method could not be confirmed. No payment or collection was created." };
    revalidatePath("/club/members","layout"); revalidatePath(`/club/members/customer/${encodeURIComponent(input.customerId)}`);
    return {ok:true};
  } catch { return {ok:false,error:"Payment method could not be confirmed. No payment or collection was created."}; }
}

export async function createMadhouseManagedPaymentExceptionAction(input: { organisationId: string; membershipId: string; customerId: string; failedTransactionId: string; agreedPaymentDate: string; reason: string; collectionControlReview: string }): Promise<{ ok: true; hardAccessDeadline: string } | { ok: false; error: string }> {
  try {
    const supabase = await serverSupabase();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return { ok: false, error: "Sign in with authorised Club access." };
    const context = await resolveClubOperationalContext(supabase, user.id, input.organisationId);
    if (!context || context.organisation.slug !== "madhouse-gym" || !(await context.repository.hasCapability(context.organisation.id, user.id, "payments.extend_grace"))) return { ok: false, error: "Payment exception management is not authorised." };
    if (![input.membershipId, input.customerId, input.failedTransactionId].every(value => /^[0-9a-f-]{36}$/i.test(value)) || !/^\d{4}-\d{2}-\d{2}$/.test(input.agreedPaymentDate) || input.reason.trim().length < 8 || input.collectionControlReview.trim().length < 20) return { ok: false, error: "Select verified failed payment evidence and record the agreed date and collection-control review." };
    const { data, error } = await supabase.rpc("club_create_madhouse_management_payment_exception", { p_organisation_id: context.organisation.id, p_membership_id: input.membershipId, p_customer_id: input.customerId, p_failed_transaction_id: input.failedTransactionId, p_agreed_payment_date: input.agreedPaymentDate, p_reason: input.reason.trim(), p_collection_control_review: input.collectionControlReview.trim() });
    if (error || !data || typeof data !== "object") return { ok: false, error: error?.code === "23505" ? "This membership already has verified coverage or an exception." : error?.code === "42501" ? "Payment exception management is not authorised." : "The exception was not recorded. No payment or collection was created." };
    const deadline = (data as { hardAccessDeadline?: unknown }).hardAccessDeadline;
    if (typeof deadline !== "string") return { ok: false, error: "The exception response was incomplete; refresh the profile before retrying." };
    revalidatePath("/club/members", "layout");
    revalidatePath(`/club/members/customer/${encodeURIComponent(input.customerId)}`);
    return { ok: true, hardAccessDeadline: deadline };
  } catch { return { ok: false, error: "The exception was not recorded. No payment or collection was created." }; }
}
