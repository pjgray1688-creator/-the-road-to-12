"use server";

import { createHash, randomUUID } from "node:crypto";
import { cookies } from "next/headers";
import { revalidatePath } from "next/cache";
import { assertGoCardlessConfiguration, createGoCardlessRedirectFlow, retrieveGoCardlessRedirectFlow } from "@/lib/gocardless-join-provider";
import { siteUrl } from "@/lib/site-url";
import { createStripeCheckoutSession, expireStripeCheckoutSession, retrieveStripeCheckoutSession } from "@/lib/stripe-join-provider";
import { readStripeMerchantConfig } from "@/lib/stripe-merchant";
import { assertMadhouseStripeEnvironment } from "@/lib/madhouse-payment-safety";
import { adminSupabase } from "@/lib/supabase-admin";
import { serverSupabase } from "@/lib/supabase-server";
import { MADHOUSE_DAY_PASS_ACCEPTANCE_RECIPIENT, MADHOUSE_PRODUCTION_ORGANISATION_ID, MADHOUSE_PUBLIC_JOINING_TEST_ORGANISATION_ID, isMadhousePublicJoiningTestRecipient, madhousePublicJoiningAcceptanceOnly, madhousePublicJoiningEnabled, madhousePublicJoiningMode, madhousePublicJoiningOrganisationId, madhousePublicJoiningRequested } from "@/lib/madhouse-public-joining";
import { readMadhouseMembershipAgreement, readMadhousePrivacyNoticeUrl } from "@/lib/madhouse-membership-agreement";
import { madhouseCustomerEmailAvailable } from "@/lib/notification-provider";
import { encryptReadinessAnswers, healthAnswerEncryptionReady, validReadinessAnswers } from "@/lib/madhouse-health-screening";
import { readinessGuidance, readinessNeedsAdvice } from "@/lib/madhouse-health-screening-content";
import type { ReadinessAnswers } from "@/lib/madhouse-health-screening-content";
import { validateSecondCouplesApplicant } from "@/lib/madhouse-joining-safety";
import { MADHOUSE_FLASH_SALE_VERSION, madhouseFlashSaleCheckoutExpiry } from "@/lib/madhouse-new-year-flash-sale";

export type JoiningActionResult = { ok: true; requestId: string; status: string; paymentState: string; productName: string; amountMinor: number; upfrontAmountMinor: number; checkoutKind: string; billing: string; durationDays?: number } | { ok: false; error: string; existingMember?: boolean };
export type JoinDetails = {
  organisationId: string; productId: string; locationId?: string; firstName: string; lastName: string;
  email: string; phone: string; dateOfBirth?: string; addressLine1: string; addressLine2?: string;
  townCity?: string; postcode: string; emergencyName: string; emergencyPhone: string;
  termsAccepted: boolean; privacyAccepted: boolean; marketingConsent: boolean;
  flashSaleAccepted?: boolean;
  membershipTermsVersion?: string; membershipTermsUrl?: string;
  membershipTermsSha256?: string;
  privacyNoticeUrl?: string;
  healthDeclarationVersionId?: string; healthDeclarationAccepted?: boolean;
  secondMember?: { firstName: string; lastName: string; email: string; phone: string; termsAccepted: boolean; screeningVersionId: string; declarationVersionId: string; screeningCompleted: boolean; screeningAnswers: Record<string, "yes" | "no" | "unsure">; adviceAcknowledged: boolean };
  screeningVersionId?: string; declarationVersionId?: string; screeningAnswers?: ReadinessAnswers;
  storeHealthAnswers?: boolean; explicitHealthDataConsent?: boolean; screeningRequiresAdvice?: boolean; healthAdviceAcknowledged?: boolean;
  paymentMethod: "card" | "direct_debit" | "card_and_direct_debit" | "staff_manual"; idempotencyKey: string;
};

export async function getCurrentJoinHealthDeclaration(organisationId: string) {
  const supabase = await serverSupabase();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user?.email_confirmed_at) return null;
  const { data, error } = await supabase.rpc("club_get_current_join_health_declaration", { p_organisation_id: organisationId });
  if (error || !data || typeof data !== "object") return null;
  const declaration = data as Record<string, unknown>;
  if (typeof declaration.id !== "string" || typeof declaration.title !== "string" || typeof declaration.body !== "string") return null;
  return { id: declaration.id, title: declaration.title, body: declaration.body, required: declaration.required_for_joining === true };
}

export async function getCurrentMadhouseHealthScreening(organisationId: string) {
  const supabase = await serverSupabase();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user?.email_confirmed_at) return null;
  const { data, error } = await supabase.rpc("club_get_current_madhouse_health_screening", { p_organisation_id: organisationId });
  if (error || !data || typeof data !== "object") return null;
  const row = data as Record<string, unknown>;
  if (typeof row.id !== "string" || typeof row.declaration_id !== "string" || !Array.isArray(row.questions)) return null;
  return {
    id: row.id, version: String(row.version ?? ""), title: String(row.title ?? ""),
    questions: row.questions.filter((q): q is {key:string;text:string} => Boolean(q && typeof q === "object" && typeof (q as {key?:unknown}).key === "string" && typeof (q as {text?:unknown}).text === "string")),
    declarationId: row.declaration_id as string, sourceReference: String(row.source_reference ?? ""), storageAllowed: row.encrypted_answer_storage_enabled === true,
  };
}

export async function startClubJoiningAction(input: JoinDetails): Promise<JoiningActionResult> {
  if (madhousePublicJoiningRequested() && !madhousePublicJoiningEnabled()) return { ok: false, error: "Madhouse Preview joining is unavailable until the isolated test environment is configured." };
  try {
    const supabase = await serverSupabase();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return { ok: false, error: "Create or sign into your personal R12 account to continue." };
    if (!user.email_confirmed_at) return { ok: false, error: "Confirm your email before continuing." };
    if (!user.email || input.email.trim().toLowerCase() !== user.email.trim().toLowerCase()) return { ok: false, error: "Use the verified email address on your account for this membership." };
    let publicMadhouseAgreement: ReturnType<typeof readMadhouseMembershipAgreement> = null;
    const knownMadhouseId = input.organisationId === MADHOUSE_PUBLIC_JOINING_TEST_ORGANISATION_ID || input.organisationId === MADHOUSE_PRODUCTION_ORGANISATION_ID;
    const inspectOrganisation = knownMadhouseId || madhousePublicJoiningEnabled();
    const organisations = inspectOrganisation
      ? await supabase.rpc("club_list_joinable_organisations")
      : { data: null, error: null };
    const organisation = !organisations.error && Array.isArray(organisations.data)
      ? (organisations.data as Array<Record<string, unknown>>).find(item => item.id === input.organisationId)
      : null;
    if (organisation?.slug === "madhouse-gym" || knownMadhouseId) {
      if (!madhousePublicJoiningEnabled()) return { ok: false, error: "Madhouse online joining is not open yet." };
      if (organisations.error || organisation?.slug !== "madhouse-gym" || organisation.id !== madhousePublicJoiningOrganisationId()) return { ok: false, error: "This Madhouse joining environment is not configured for this organisation." };
      if (madhousePublicJoiningMode() === "preview" && !isMadhousePublicJoiningTestRecipient(user.email)) {
        return { ok: false, error: "This isolated joining flow accepts authorised test recipients only." };
      }
      if (madhousePublicJoiningAcceptanceOnly() && user.email.trim().toLowerCase() !== MADHOUSE_DAY_PASS_ACCEPTANCE_RECIPIENT) {
        return { ok: false, error: "This controlled acceptance is restricted to the authorised test account." };
      }
      if (!madhouseCustomerEmailAvailable()) return { ok: false, error: "Madhouse confirmation email is not ready, so online joining is temporarily unavailable." };
      publicMadhouseAgreement = readMadhouseMembershipAgreement();
      const privacyNoticeUrl = readMadhousePrivacyNoticeUrl();
      if (!publicMadhouseAgreement || !input.termsAccepted || input.membershipTermsVersion !== publicMadhouseAgreement.version
          || input.membershipTermsUrl !== publicMadhouseAgreement.url || input.membershipTermsSha256 !== publicMadhouseAgreement.contentSha256) {
        return { ok: false, error: "Review and accept the current Madhouse membership agreement before continuing." };
      }
      if (!privacyNoticeUrl || !input.privacyAccepted || input.privacyNoticeUrl !== privacyNoticeUrl) {
        return { ok: false, error: "Read the current Madhouse privacy notice before continuing." };
      }
    }
    const { data: healthData, error: healthError } = await supabase.rpc("club_get_current_join_health_declaration", { p_organisation_id: input.organisationId });
    if (!healthError && healthData && typeof healthData === "object") {
      const declaration = healthData as { id?: unknown; required_for_joining?: unknown };
      if (typeof declaration.id === "string" && declaration.required_for_joining === true
          && (input.healthDeclarationVersionId !== declaration.id || input.healthDeclarationAccepted !== true)) {
        return { ok: false, error: "Read and accept the current required health declaration before continuing." };
      }
      if (typeof declaration.id === "string" && input.healthDeclarationAccepted === true) {
        if (input.healthDeclarationVersionId !== declaration.id) return { ok: false, error: "The health declaration changed. Refresh this page and review the current version." };
        const { error: acceptanceError } = await supabase.rpc("club_accept_join_health_declaration", {
          p_organisation_id: input.organisationId, p_version_id: declaration.id,
        });
        if (acceptanceError) return { ok: false, error: "Your declaration acceptance could not be recorded. Please try again." };
      }
    } else if (!healthError && input.healthDeclarationAccepted) {
      return { ok: false, error: "The health declaration is unavailable. Refresh the page and try again." };
    }
    const isMadhousePublic = publicMadhouseAgreement !== null;
    let screeningRecordId: string | undefined;
    if (isMadhousePublic) {
      const current = await getCurrentMadhouseHealthScreening(input.organisationId);
      if (!current || input.screeningVersionId !== current.id || input.declarationVersionId !== current.declarationId
        || input.healthDeclarationVersionId !== current.declarationId || !input.healthDeclarationAccepted
        || !validReadinessAnswers(input.screeningAnswers)) {
        return { ok: false, error: "Complete the current health screening and declaration before continuing." };
      }
      const adviceRecommended = readinessNeedsAdvice(input.screeningAnswers);
      if (adviceRecommended && input.healthAdviceAcknowledged !== true) {
        return { ok: false, error: readinessGuidance(input.screeningAnswers) };
      }
      const storeAnswers = input.storeHealthAnswers === true;
      if (storeAnswers && !input.explicitHealthDataConsent) return { ok: false, error: "Confirm optional health-answer storage or continue without saving your answers." };
      if (storeAnswers && !healthAnswerEncryptionReady()) {
        return { ok: false, error: "Secure health-answer storage is unavailable. Choose private self-screening to continue without saving your answers." };
      }
      const encrypted = storeAnswers ? encryptReadinessAnswers({ userId: user.id, version: current.version, answers: input.screeningAnswers! }) : null;
      const screening = await adminSupabase().rpc("club_record_madhouse_health_screening", {
        p_user_id: user.id,
        p_organisation_id: input.organisationId,
        p_screening_version_id: current.id,
        p_declaration_version_id: current.declarationId,
        p_idempotency_key: input.idempotencyKey,
        p_answers_stored: storeAnswers,
        p_storage_consent: storeAnswers && input.explicitHealthDataConsent === true,
        p_answers_ciphertext: encrypted?.ciphertext ?? null,
        p_answers_iv: encrypted?.iv ?? null,
        p_answers_tag: encrypted?.tag ?? null,
      });
      if (screening.error || !screening.data || typeof screening.data !== "object") return { ok: false, error: "Your screening could not be securely recorded. No payment was started." };
      screeningRecordId = String((screening.data as Record<string, unknown>).id ?? "");
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(screeningRecordId)) {
        return { ok: false, error: "Your screening could not be linked securely. No payment was started." };
      }
    }
    const rpcArgs = {
      p_organisation_id: input.organisationId, p_product_id: input.productId, p_home_location_id: input.locationId || null,
      p_first_name: input.firstName, p_last_name: input.lastName, p_email: input.email, p_phone: input.phone,
      p_date_of_birth: input.dateOfBirth || null, p_address_line_1: input.addressLine1, p_address_line_2: input.addressLine2 ?? "",
      p_town_city: input.townCity ?? "", p_postcode: input.postcode, p_emergency_name: input.emergencyName,
      p_emergency_phone: input.emergencyPhone, p_terms_accepted: input.termsAccepted,
      p_privacy_accepted: input.privacyAccepted, p_marketing_consent: input.marketingConsent,
      p_payment_method: input.paymentMethod, p_idempotency_key: input.idempotencyKey,
    };
    const { data, error } = publicMadhouseAgreement
      ? await supabase.rpc("club_start_madhouse_public_joining_optional_home_location", { ...rpcArgs, p_terms_version: publicMadhouseAgreement.version, p_terms_url: publicMadhouseAgreement.url, p_privacy_notice_url: readMadhousePrivacyNoticeUrl(), p_terms_sha256: publicMadhouseAgreement.contentSha256 })
      : await supabase.rpc("club_start_membership_joining_optional_home_location", rpcArgs);
    if (error) {
      const safeMessage = String(error.message ?? "")
        .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[email]")
        .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\b/gi, "[id]")
        .replace(/\b\d{7,}\b/g, "[number]")
        .slice(0, 240);
      console.error("[club-join] membership submission RPC failed", { code: error.code ?? "UNKNOWN", message: safeMessage });
      return error.code === "23505"
        ? { ok: false, existingMember: true, error: "A Madhouse member record already matches this email. Use ‘I’m already a member’ so your existing membership is preserved." }
        : { ok: false, error: "Joining could not be saved. Check every required detail and try again." };
    }
    const result = (data ?? {}) as Record<string, Record<string, unknown>>;
    const request = result.request ?? {}; const product = result.product ?? {};
    if (publicMadhouseAgreement) {
      const flashAcceptance = await supabase.rpc("club_accept_madhouse_new_year_flash_sale_terms", {
        p_join_request_id: String(request.id), p_terms_version: MADHOUSE_FLASH_SALE_VERSION,
        p_accepted: input.flashSaleAccepted === true,
      });
      if (flashAcceptance.error) return { ok: false, error: "The one-day offer terms could not be verified. Review the current offer and try again; no payment was started." };
    }
    if (publicMadhouseAgreement && /couples/i.test(String(product.name ?? ""))) {
      const second = input.secondMember;
      if (!second || !second.termsAccepted || !second.screeningCompleted || !second.screeningVersionId || !second.declarationVersionId) {
        return { ok: false, error: "The second member must complete their own details, agreement acceptance and health screening before payment." };
      }
      const applicantError = validateSecondCouplesApplicant({ firstName: second.firstName, lastName: second.lastName, email: second.email,
        payerEmail: input.email, phone: second.phone, termsAccepted: second.termsAccepted, answers: second.screeningAnswers,
        adviceAcknowledged: second.adviceAcknowledged });
      if (applicantError) return { ok: false, error: applicantError };
      const { error: secondError } = await supabase.rpc("club_save_madhouse_join_coparticipant", {
        p_join_request_id: String(request.id), p_first_name: second.firstName, p_last_name: second.lastName,
        p_email: second.email, p_phone: second.phone, p_terms_version: publicMadhouseAgreement.version,
        p_terms_sha256: publicMadhouseAgreement.contentSha256, p_privacy_notice_url: readMadhousePrivacyNoticeUrl(),
        p_screening_version_id: second.screeningVersionId, p_declaration_version_id: second.declarationVersionId,
        p_consent_attested: second.termsAccepted, p_screening_completed: second.screeningCompleted,
        p_screening_answers: second.screeningAnswers, p_advice_acknowledged: second.adviceAcknowledged,
      });
      if (secondError) return { ok: false, error: secondError.code === "23505" ? "The second member’s identity is already attached to another customer. Contact Madhouse before paying." : "The second member’s details could not be saved securely. No payment was started." };
    }
    if (publicMadhouseAgreement) {
      const agreementSha256 = createHash("sha256").update(publicMadhouseAgreement.content, "utf8").digest("hex");
      if (agreementSha256 !== publicMadhouseAgreement.contentSha256) return { ok: false, error: "The current membership agreement changed. Refresh the page and review it again." };
      const { error: snapshotError } = await adminSupabase().rpc("club_record_madhouse_join_agreement_snapshot", {
        p_join_request_id: String(request.id), p_user_id: user.id,
        p_agreement_version: publicMadhouseAgreement.version, p_agreement_url: publicMadhouseAgreement.url,
        p_privacy_notice_url: publicMadhouseAgreement.privacyNoticeUrl,
        p_agreement_content: publicMadhouseAgreement.content, p_agreement_sha256: agreementSha256,
      });
      if (snapshotError) return { ok: false, error: "The accepted membership agreement could not be safely recorded. No payment was started." };
    }
    if (screeningRecordId) {
      const { error: attachError } = await supabase.rpc("club_attach_madhouse_health_screening_to_join", { p_record_id: screeningRecordId, p_join_request_id: String(request.id) });
      if (attachError) return { ok: false, error: "Your health documents could not be linked to the saved application. No payment was started." };
    }
    let status = String(request.status); let paymentState = String(request.payment_state);
    if (status === "ready_to_activate") {
      const activation = await supabase.rpc("club_activate_no_payment_join", { p_request_id: String(request.id) });
      if (activation.error) return { ok: false, error: "Your details are saved, but the membership could not be activated. Please resume and try again." };
      status = "active"; paymentState = "not_required";
    }
    revalidatePath("/join"); revalidatePath("/member-hub");
    return { ok: true, requestId: String(request.id), status, paymentState, productName: String(product.name), amountMinor: Number(product.price_minor), upfrontAmountMinor: Number(request.upfront_amount_minor ?? product.price_minor), checkoutKind: String(request.checkout_kind ?? "one_off"), billing: String(product.billing), ...(product.duration_days != null ? { durationDays: Number(product.duration_days) } : {}) };
  } catch { return { ok: false, error: "Joining could not be saved." }; }
}

export async function claimExistingMemberAction(organisationId: string, customerId: string) {
  const supabase = await serverSupabase();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user?.email_confirmed_at) return { ok: false as const, error: "Sign in with a verified email first." };
  const { error } = await supabase.rpc("club_claim_existing_member", { p_organisation_id: organisationId, p_customer_id: customerId });
  if (error) return { ok: false as const, error: "This membership could not be safely matched. Ask Madhouse staff to verify and link it." };
  revalidatePath("/member-hub");
  return { ok: true as const };
}

/** Repeat-pass renewal always performs a fresh private self-screen. Answers are
 * never stored here; the customer must re-screen after annual expiry and affirm
 * whether their circumstances have changed before the server prepares Checkout. */
export async function startMadhouseRepeatPassAction(input: { organisationId:string; productId?:string; idempotencyKey:string; answers:ReadinessAnswers; healthCircumstancesConfirmed:boolean; healthChanged:boolean; adviceAcknowledged:boolean; renewalOnly?:boolean }): Promise<ProviderActionResult> {
  try {
    const supabase=await serverSupabase(); const {data:{user}}=await supabase.auth.getUser();
    if(!user?.email_confirmed_at||!user.email) return {ok:false,error:"Sign in with a confirmed email to buy another pass."};
    if(!validReadinessAnswers(input.answers)||input.healthCircumstancesConfirmed!==true||!/^([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/i.test(input.idempotencyKey)) return {ok:false,error:"Complete the exercise readiness questions and health confirmation."};
    if(readinessNeedsAdvice(input.answers)&&!input.adviceAcknowledged) return {ok:false,error:readinessGuidance(input.answers)};
    const status=await supabase.rpc("club_get_my_madhouse_health_screening_status",{p_organisation_id:input.organisationId});
    if(status.error||!status.data||typeof status.data!=="object"||(status.data as Record<string,unknown>).eligible!==true) return {ok:false,error:"A linked Madhouse member or pass account is required."};
    if(!input.renewalOnly){
      const options=await supabase.rpc("club_list_my_madhouse_repeat_pass_options",{p_organisation_id:input.organisationId});
      const data=options.data&&typeof options.data==="object"?options.data as Record<string,unknown>:undefined;
      const products=Array.isArray(data?.products)?data.products as Array<Record<string,unknown>>:[];
      if(options.error||data?.eligible!==true||!products.some(product=>product.id===input.productId)) return {ok:false,error:"This account is not eligible to buy that Madhouse pass."};
    }
    const franchiseConfig=input.renewalOnly?undefined:readStripeMerchantConfig("madhouse_franchise");
    if(franchiseConfig) assertMadhouseStripeEnvironment(input.organisationId,"madhouse_franchise",franchiseConfig.mode);
    const screening=await getCurrentMadhouseHealthScreening(input.organisationId);
    if(!screening) return {ok:false,error:"The current Madhouse screening is unavailable."};
    if(input.renewalOnly){
      const status=await supabase.rpc("club_get_my_madhouse_health_screening_status",{p_organisation_id:input.organisationId});
      if(status.error||!status.data||typeof status.data!=="object") return {ok:false,error:"Your screening renewal status could not be checked."};
      if((status.data as Record<string,unknown>).due!==true&&!input.healthChanged) return {ok:false,error:"Your annual screening is not due yet. If your circumstances have changed, record a new screening using the changed-health option."};
    }
    const saved=await adminSupabase().rpc("club_record_madhouse_health_screening",{
      p_user_id:user.id,p_organisation_id:input.organisationId,p_screening_version_id:screening.id,p_declaration_version_id:screening.declarationId,
      p_idempotency_key:input.idempotencyKey,p_answers_stored:false,p_storage_consent:false,p_answers_ciphertext:null,p_answers_iv:null,p_answers_tag:null,
    });
    if(saved.error) return {ok:false,error:"Your private screening could not be recorded. No payment was started."};
    const savedRecord=saved.data as Record<string,unknown>;
    if(typeof savedRecord.id!=="string") return {ok:false,error:"Your private screening could not be confirmed. No payment was started."};
    const {data:verifiedRecord,error:changeAuditError}=await adminSupabase().from("club_madhouse_health_screening_records").update({circumstances_changed:input.healthChanged})
      .eq("id",savedRecord.id).eq("organisation_id",input.organisationId).eq("user_id",user.id)
      .select("id,circumstances_changed,screening_version_id,declaration_version_id").maybeSingle();
    if(changeAuditError||!verifiedRecord||verifiedRecord.id!==savedRecord.id||verifiedRecord.circumstances_changed!==input.healthChanged
      ||verifiedRecord.screening_version_id!==screening.id||verifiedRecord.declaration_version_id!==screening.declarationId) {
      return {ok:false,error:"Your screening could not be confirmed as saved. Please try again; no payment was started."};
    }
    const declaration=await supabase.rpc("club_accept_join_health_declaration",{p_organisation_id:input.organisationId,p_version_id:screening.declarationId});
    if(declaration.error) return {ok:false,error:"Your current health declaration could not be recorded. No payment was started."};
    if(input.renewalOnly) { revalidatePath("/member-hub/profile"); return {ok:true,message:"Your updated exercise readiness screening and declaration are recorded privately. No answers were saved."}; }
    if(!input.productId) return {ok:false,error:"Choose a Day Pass or Week Pass."};
    const prepared=await supabase.rpc("club_prepare_madhouse_repeat_pass",{p_organisation_id:input.organisationId,p_product_id:input.productId,p_idempotency_key:input.idempotencyKey});
    const request=prepared.data&&typeof prepared.data==="object"?((prepared.data as Record<string,unknown>).request as Record<string,unknown>|undefined):undefined;
    const requestId=String(request?.id??"");
    if(prepared.error||!requestId) return {ok:false,error:"This account is not eligible to buy that pass, or a previous purchase is still active."};
    let provider=await prepareProvider(requestId,"stripe"); const config=franchiseConfig;
    if(!config) throw new Error("Madhouse Franchise Stripe configuration is unavailable");
    if(provider.stripe_account_id&&provider.stripe_account_id!==config.accountId) throw new Error("Stripe account does not match the saved pass attempt");
    if(provider.stripe_checkout_session_id){
      const prior=await retrieveStripeCheckoutSession(provider.stripe_checkout_session_id);
      if(prior.status==="open"&&prior.url) return {ok:true,url:prior.url};
      if(prior.status==="complete") return {ok:true,pending:true,message:"Stripe is confirming the paid pass. Access will appear after its signed confirmation."};
      provider=await prepareProvider(requestId,"stripe",provider.stripe_checkout_session_id);
    }
    const bound=await adminSupabase().rpc("club_bind_stripe_join_account",{p_request_id:requestId,p_account_id:config.accountId});
    if(bound.error) throw new Error("Stripe pass merchant could not be bound");
    const base=siteUrl();
    const session=await createStripeCheckoutSession({requestId,generation:provider.stripe_checkout_generation,membershipProductId:provider.membership_product_id,email:user.email,
      productName:provider.product_name,stripeCustomerId:provider.stripe_customer_id,checkoutKind:provider.checkout_kind,joiningFeeMinor:0,
      recurringAmountMinor:provider.first_period_minor,upfrontAmountMinor:provider.upfront_amount_minor,currency:provider.currency,
      successUrl:`${base}/member-hub/shop?payment=processing&attempt_id=${encodeURIComponent(requestId)}`,
      cancelUrl:`${base}/member-hub/shop?payment=cancelled&attempt_id=${encodeURIComponent(requestId)}`});
    if(!session.url||session.amount_total!==provider.upfront_amount_minor) throw new Error("Stripe pass amount did not match the saved product price");
    const stored=await storeProviderResource({requestId,provider:"stripe",primaryReference:session.id,paymentReference:session.payment_intent,customerReference:session.customer,mandateReference:session.subscription});
    void stored;
    return {ok:true,url:session.url};
  } catch { return {ok:false,error:"Another pass could not be started. No charge was made unless Stripe Checkout was opened."}; }
}

type ProviderContext = {
  id: string; membership_product_id: string; organisation_slug: string; product_name: string; currency: string; upfront_amount_minor: number;
  checkout_kind: string; joining_fee_minor: number; first_period_minor: number; recurring_amount_minor?: number; recurring_starts_at?: string | null;
  upfront_payment_state: string; recurring_authority_state: string;
  email: string; stripe_checkout_session_id?: string | null; stripe_checkout_generation: number;
  madhouse_offer_campaign_key?: string | null; madhouse_offer_expires_at?: string | null;
  stripe_customer_id?: string | null; stripe_account_id?: string | null;
  gocardless_redirect_flow_id?: string | null; gocardless_mandate_id?: string | null; gocardless_flow_generation: number;
};

export type ProviderActionResult = { ok: true; url?: string; pending?: boolean; message?: string } | { ok: false; error: string };

// This provider handoff replaces the former "Online payment setup is not available yet" dead end.

async function prepareProvider(requestId: string, provider: "stripe" | "gocardless", replaceReference?: string) {
  const supabase = await serverSupabase();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user?.email_confirmed_at) throw new Error("Sign in with a verified email to continue.");
  const { data, error } = provider === "gocardless"
    ? await supabase.rpc("club_prepare_recurring_mandate_attempt", { p_request_id: requestId, p_replace_reference: replaceReference ?? null })
    : await supabase.rpc("club_prepare_stripe_membership_attempt", { p_request_id: requestId, p_replace_reference: replaceReference ?? null });
  if (error || !data) throw new Error(provider === "stripe" ? "Card checkout is not available for this joining attempt." : "Direct Debit setup is not available for this joining attempt.");
  return data as ProviderContext;
}

/** Prevent a resumed Madhouse application from reaching Stripe unless its
 * exact accepted agreement and current health screening are durably attached.
 * If only the immutable agreement snapshot is missing, it may be reconstructed
 * from the request's already-recorded exact version/hash/acceptance timestamp.
 * No consent timestamp or payment evidence is created by this recovery. */
async function verifyMadhouseJoinCheckoutEvidence(requestId: string, userId: string) {
  const admin = adminSupabase();
  const { data: request, error: requestError } = await admin.from("club_membership_join_requests")
    .select("id,organisation_id,user_id,product_id,membership_terms_version,membership_terms_url,privacy_notice_url,membership_terms_sha256,terms_accepted_at")
    .eq("id", requestId).eq("user_id", userId).maybeSingle();
  if (requestError || !request) throw new Error("This joining application could not be verified. No payment was started.");
  const { data: organisation, error: organisationError } = await admin.from("club_organisations")
    .select("slug").eq("id", request.organisation_id).maybeSingle();
  if (organisationError) throw new Error("The membership organisation could not be verified. No payment was started.");
  if (organisation?.slug !== "madhouse-gym") return;

  const agreement = readMadhouseMembershipAgreement();
  const privacyNoticeUrl = readMadhousePrivacyNoticeUrl();
  if (!agreement || !privacyNoticeUrl || !request.terms_accepted_at
      || request.membership_terms_version !== agreement.version
      || request.membership_terms_url !== agreement.url
      || request.membership_terms_sha256 !== agreement.contentSha256
      || request.privacy_notice_url !== privacyNoticeUrl) {
    throw new Error("Review the current Madhouse membership agreement and privacy notice again before paying. No payment was started.");
  }

  let { data: snapshot, error: snapshotError } = await admin.from("club_madhouse_join_agreement_snapshots")
    .select("user_id,agreement_version,agreement_url,privacy_notice_url,agreement_content,agreement_sha256,accepted_at")
    .eq("organisation_id", request.organisation_id).eq("join_request_id", request.id).maybeSingle();
  if (snapshotError) throw new Error("The accepted membership agreement could not be verified. No payment was started.");
  if (!snapshot) {
    const { error } = await admin.rpc("club_record_madhouse_join_agreement_snapshot", {
      p_join_request_id: request.id, p_user_id: request.user_id, p_agreement_version: agreement.version,
      p_agreement_url: agreement.url, p_privacy_notice_url: privacyNoticeUrl,
      p_agreement_content: agreement.content, p_agreement_sha256: agreement.contentSha256,
    });
    if (error) throw new Error("The accepted membership agreement snapshot could not be recovered. Return to joining and review it again; no payment was started.");
    const verified = await admin.from("club_madhouse_join_agreement_snapshots")
      .select("user_id,agreement_version,agreement_url,privacy_notice_url,agreement_content,agreement_sha256,accepted_at")
      .eq("organisation_id", request.organisation_id).eq("join_request_id", request.id).maybeSingle();
    snapshot = verified.data;
    snapshotError = verified.error;
  }
  if (snapshotError || !snapshot || snapshot.user_id !== userId
      || snapshot.agreement_version !== agreement.version || snapshot.agreement_url !== agreement.url
      || snapshot.privacy_notice_url !== privacyNoticeUrl || snapshot.agreement_content !== agreement.content
      || snapshot.agreement_sha256 !== agreement.contentSha256
      || new Date(snapshot.accepted_at).getTime() !== new Date(request.terms_accepted_at).getTime()) {
    throw new Error("The accepted membership agreement does not match this application. No payment was started.");
  }

  const currentScreening = await getCurrentMadhouseHealthScreening(request.organisation_id);
  if (!currentScreening) throw new Error("The current Madhouse health screening is unavailable. No payment was started.");
  const { data: healthRecord, error: healthError } = await admin.from("club_madhouse_health_screening_records")
    .select("id,user_id,screening_version_id,declaration_version_id,completed_at")
    .eq("organisation_id", request.organisation_id).eq("join_request_id", request.id).eq("user_id", userId)
    .eq("screening_version_id", currentScreening.id).eq("declaration_version_id", currentScreening.declarationId)
    .not("completed_at", "is", null)
    .order("completed_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (healthError || !healthRecord) throw new Error("Complete and save the current health screening again before paying. No payment was started.");

  const { data: product, error: productError } = await admin.from("club_products")
    .select("name").eq("id", request.product_id).eq("organisation_id", request.organisation_id).maybeSingle();
  if (productError || !product) throw new Error("The selected membership could not be verified. No payment was started.");
  if (/^couples membership$/i.test(String(product.name))) {
    const { data: partner, error: partnerError } = await admin.from("club_madhouse_join_coparticipants")
      .select("terms_version,terms_sha256,privacy_notice_url,screening_version_id,declaration_version_id,consent_attested_at,screening_completed_at,state")
      .eq("organisation_id", request.organisation_id).eq("join_request_id", request.id).maybeSingle();
    if (partnerError || !partner || partner.terms_version !== agreement.version
        || partner.terms_sha256 !== agreement.contentSha256 || partner.privacy_notice_url !== privacyNoticeUrl
        || partner.screening_version_id !== currentScreening.id || partner.declaration_version_id !== currentScreening.declarationId
        || !partner.consent_attested_at || !partner.screening_completed_at || !["ready", "holder_created"].includes(partner.state)) {
      throw new Error("The second Couples member must review the current agreement and screening before payment. No payment was started.");
    }
  }
}

async function storeProviderResource(input: { requestId: string; provider: "stripe" | "gocardless"; primaryReference: string; paymentReference?: string | null; customerReference?: string | null; bankReference?: string | null; mandateReference?: string | null }) {
  const { error } = input.provider === "stripe"
    ? await adminSupabase().rpc("club_store_stripe_join_resource", {
      p_request_id: input.requestId, p_checkout_session_id: input.primaryReference,
      p_payment_intent_id: input.paymentReference ?? null, p_customer_id: input.customerReference ?? null,
      p_subscription_id: input.mandateReference ?? null,
    })
    : await adminSupabase().rpc("club_store_join_provider_resource", {
      p_request_id: input.requestId, p_provider_type: input.provider, p_primary_reference: input.primaryReference,
      p_payment_reference: input.paymentReference ?? null, p_customer_reference: input.customerReference ?? null,
      p_bank_account_reference: input.bankReference ?? null, p_mandate_reference: input.mandateReference ?? null,
    });
  if (error) throw new Error("The provider session could not be linked to this joining attempt.");
}

export async function startJoinCardCheckoutAction(requestId: string, continuation?: "transformation-2027"): Promise<ProviderActionResult> {
  try {
    if (madhousePublicJoiningRequested() && !madhousePublicJoiningEnabled()) throw new Error("Madhouse joining is unavailable until this environment is configured.");
    if (madhousePublicJoiningAcceptanceOnly()) {
      const supabase = await serverSupabase();
      const { data: { user } } = await supabase.auth.getUser();
      if (!user?.email_confirmed_at || user.email?.trim().toLowerCase() !== MADHOUSE_DAY_PASS_ACCEPTANCE_RECIPIENT) {
        throw new Error("This controlled acceptance is restricted to the authorised test account.");
      }
    }
    if (!process.env.STRIPE_FRANCHISE_SECRET_KEY) throw new Error("Madhouse Franchise Stripe checkout is not configured");
    const joiningClient = await serverSupabase();
    const { data: joiningUser } = await joiningClient.auth.getUser();
    if (!joiningUser.user?.email_confirmed_at) throw new Error("Sign in with your verified email before continuing.");
    await verifyMadhouseJoinCheckoutEvidence(requestId, joiningUser.user.id);
    let context = await prepareProvider(requestId, "stripe");
    if (madhousePublicJoiningAcceptanceOnly() && (context.organisation_slug !== "madhouse-gym" || context.checkout_kind !== "day_pass"
      || context.upfront_amount_minor !== 500 || context.first_period_minor !== 500 || context.joining_fee_minor !== 0
      || context.currency.toUpperCase() !== "GBP")) {
      throw new Error("Controlled acceptance permits only the £5 Madhouse Day Pass. No checkout was started.");
    }
    if (madhousePublicJoiningAcceptanceOnly()) {
      const supabase = await serverSupabase();
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) throw new Error("Sign in to the authorised Day Pass acceptance account.");
      const gate = await adminSupabase().rpc("club_madhouse_day_pass_acceptance_allowed", {
        p_organisation_id: madhousePublicJoiningOrganisationId(),
        p_product_id: context.membership_product_id,
        p_user_id: user.id,
      });
      if (gate.error || gate.data !== true) throw new Error("The controlled Day Pass acceptance window is closed. No checkout was started.");
    }
    let stripeConfig = readStripeMerchantConfig("madhouse_franchise");
    assertMadhouseStripeMode(context.organisation_slug, stripeConfig.mode);
    if (context.stripe_account_id && context.stripe_account_id !== stripeConfig.accountId) {
      throw new Error("This joining attempt is bound to a different Stripe account. Contact Madhouse before continuing.");
    }
    let { error: accountError } = await adminSupabase().rpc("club_bind_stripe_join_account", { p_request_id: requestId, p_account_id: stripeConfig.accountId });
    if (accountError) throw new Error("Stripe membership account could not be bound to the joining request.");
    if (context.stripe_checkout_session_id) {
      const existing = await retrieveStripeCheckoutSession(context.stripe_checkout_session_id);
      if (existing.status === "open" && existing.url) {
        if (context.madhouse_offer_campaign_key === "2027-new-years-day-flash") {
          const deadline = Date.parse(context.madhouse_offer_expires_at ?? "");
          if (!Number.isFinite(deadline) || Date.now() >= deadline) throw new Error("The New Year offer has ended. Restart joining to see the current price.");
          const deadlineEpoch = Math.floor(deadline / 1000);
          if (!Number.isSafeInteger(existing.expires_at) || existing.expires_at! > deadlineEpoch) {
            await expireStripeCheckoutSession(existing.id);
          } else return { ok: true, url: existing.url };
        } else return { ok: true, url: existing.url };
      }
      if (existing.status === "complete" && ![context.upfront_payment_state, context.recurring_authority_state].includes("failed")) return { ok: true, pending: true, message: "Stripe is confirming your payment and subscription. This page will update after the signed webhook arrives." };
      context = await prepareProvider(requestId, "stripe", context.stripe_checkout_session_id!);
      stripeConfig = readStripeMerchantConfig("madhouse_franchise");
      assertMadhouseStripeMode(context.organisation_slug, stripeConfig.mode);
      if (context.stripe_account_id && context.stripe_account_id !== stripeConfig.accountId) {
        throw new Error("This joining attempt is bound to a different Stripe account. Contact Madhouse before continuing.");
      }
      ({ error: accountError } = await adminSupabase().rpc("club_bind_stripe_join_account", { p_request_id: requestId, p_account_id: stripeConfig.accountId }));
      if (accountError) throw new Error("Stripe membership account could not be bound to the joining request.");
    }
    const base = siteUrl();
    const flashSaleExpiry = context.madhouse_offer_campaign_key === "2027-new-years-day-flash"
      ? madhouseFlashSaleCheckoutExpiry(Date.now(), context.madhouse_offer_expires_at ?? "")
      : undefined;
    const session = await createStripeCheckoutSession({
      requestId, generation: context.stripe_checkout_generation, membershipProductId: context.membership_product_id, email: context.email, productName: context.product_name,
      stripeCustomerId: context.stripe_customer_id,
      checkoutKind: context.checkout_kind, joiningFeeMinor: context.joining_fee_minor,
      firstPeriodMinor: context.first_period_minor, recurringAmountMinor: context.recurring_amount_minor ?? context.first_period_minor,
      recurringStartsAt: context.recurring_starts_at ?? undefined,
      expiresAt: flashSaleExpiry,
      upfrontAmountMinor: context.upfront_amount_minor, currency: context.currency,
      successUrl: context.organisation_slug === "madhouse-gym" ? `${base}/join/madhouse-gym?billing=card-returned${continuation ? "&programme=transformation-2027" : ""}` : `${base}/join/${encodeURIComponent(context.organisation_slug)}?billing=card-returned`,
      cancelUrl: context.organisation_slug === "madhouse-gym" ? `${base}/join/madhouse-gym?billing=card-cancelled${continuation ? "&programme=transformation-2027" : ""}` : `${base}/join/${encodeURIComponent(context.organisation_slug)}?billing=card-cancelled`,
    });
    if (!session.id || !session.url || session.amount_total !== context.upfront_amount_minor) throw new Error("Stripe returned an invalid checkout session.");
    await storeProviderResource({ requestId, provider: "stripe", primaryReference: session.id, paymentReference: session.payment_intent, customerReference: session.customer, mandateReference: session.subscription });
    return { ok: true, url: session.url };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "Card checkout could not be started." };
  }
}

function assertMadhouseStripeMode(organisationSlug: string, configuredMode: string) {
  if (organisationSlug !== "madhouse-gym") return;
  if (!madhousePublicJoiningEnabled()) throw new Error("Madhouse online joining is not open yet.");
  if (madhousePublicJoiningMode() === "preview" && configuredMode !== "test") throw new Error("Madhouse Preview joining requires Stripe test credentials.");
  if (madhousePublicJoiningMode() === "production" && configuredMode !== "live") throw new Error("Madhouse Production joining requires the live Franchise Stripe account.");
}

export async function startJoinDirectDebitAction(requestId: string): Promise<ProviderActionResult> {
  try {
    if (madhousePublicJoiningAcceptanceOnly()) throw new Error("Direct Debit and recurring collection are disabled during Day Pass acceptance.");
    const supabase = await serverSupabase();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) throw new Error("Sign in to continue with Direct Debit setup.");
    const { data: accountValue, error: accountError } = await supabase.rpc("club_get_my_join_gocardless_account", { p_request_id: requestId });
    if (accountError || (accountValue !== "carlton" && accountValue !== "rotherham")) throw new Error("The gym payment account could not be confirmed. Please contact the gym.");
    const account = accountValue;
    assertGoCardlessConfiguration(account);
    let context = await prepareProvider(requestId, "gocardless");
    if (context.gocardless_mandate_id) return { ok: true, pending: true, message: "GoCardless is confirming your Direct Debit mandate." };
    const cookieStore = await cookies();
    const cookieName = `r12_gc_${requestId}`;
    const stored = cookieStore.get(cookieName)?.value;
    let saved: { flowId: string; token: string } | undefined;
    try { saved = stored ? JSON.parse(stored) as { flowId: string; token: string } : undefined; } catch { saved = undefined; }
    if (context.gocardless_redirect_flow_id && saved?.flowId === context.gocardless_redirect_flow_id && saved.token) {
      const existing = await retrieveGoCardlessRedirectFlow(context.gocardless_redirect_flow_id, fetch, account);
      if (existing.links?.mandate) return { ok: true, pending: true, message: "GoCardless is confirming your Direct Debit mandate." };
      if (existing.redirect_url) return { ok: true, url: existing.redirect_url };
    }
    if (context.gocardless_redirect_flow_id) context = await prepareProvider(requestId, "gocardless", context.gocardless_redirect_flow_id);
    const token = randomUUID();
    const flow = await createGoCardlessRedirectFlow({
      requestId, generation: context.gocardless_flow_generation, sessionToken: token,
      description: `${context.product_name} recurring Direct Debit`,
      successUrl: `${siteUrl()}/api/club/join/gocardless/complete?request_id=${encodeURIComponent(requestId)}`,
    }, fetch, account);
    if (!flow.id || !flow.redirect_url) throw new Error("GoCardless returned an invalid mandate flow.");
    await storeProviderResource({ requestId, provider: "gocardless", primaryReference: flow.id });
    cookieStore.set(cookieName, JSON.stringify({ flowId: flow.id, token }), { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", path: "/", maxAge: 60 * 60 * 24 });
    return { ok: true, url: flow.redirect_url };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "Direct Debit setup could not be started." };
  }
}

export async function retryJoinPaymentAction(requestId: string, step: "card" | "direct_debit" = "card", continuation?: "transformation-2027") {
  return step === "card" ? startJoinCardCheckoutAction(requestId, continuation) : startJoinDirectDebitAction(requestId);
}
