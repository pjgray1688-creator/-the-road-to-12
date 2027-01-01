import Link from "next/link";
import Image from "next/image";
import { notFound } from "next/navigation";
import { AppShell, PageHeader, Surface } from "@/components/ui";
import { serverSupabase } from "@/lib/supabase-server";
import { ClubJoiningForm } from "@/components/club-joining-form";
import { BrandLockup } from "@/components/brand-lockup";
import { listPayPalCheckoutReadyProductIds } from "@/lib/paypal-pay-in-3-server";
import styles from "./join.module.css";
import { membershipRuleSummary } from "@/lib/madhouse-catalogue";
import { autoLinkVerifiedMadhouseMember } from "@/lib/madhouse-auto-link";
import { MadhousePublicJoin } from "@/components/madhouse-public-join";
import { MADHOUSE_DAY_PASS_ACCEPTANCE_RECIPIENT, madhousePublicJoiningAcceptanceOnly, madhousePublicJoiningEnabled, madhousePublicJoiningOrganisationId } from "@/lib/madhouse-public-joining";
import { readMadhouseMembershipAgreement } from "@/lib/madhouse-membership-agreement";
import { authVerificationHref } from "@/lib/auth-return";

export default async function GymJoinPage({ params, searchParams }: { params: Promise<{ clubSlug: string }>; searchParams?: Promise<{ billing?: string; request_id?: string; product?: string; programme?: string }> }) {
  const slug = (await params).clubSlug;
  if (slug === "madhouse-gym" && !madhousePublicJoiningEnabled()) return <AppShell className={`module-page ${styles.joinPage}`}>
    <Image className={styles.availabilityLogo} src="/club-branding/madhouse-club-wide.png" alt="Madhouse Gym" width={1200} height={240} priority />
    <PageHeader title="Online joining is currently unavailable" description="Madhouse is not accepting new online memberships at the moment. Please check back soon." />
    <Surface className={styles.choiceSurface}>
      <h2>Already a Madhouse member?</h2>
      <p>Link your existing membership to your verified R12 account to see your membership and access details.</p>
      <Link className={styles.actionPrimary} href="/member-hub/link">Link my existing membership <span aria-hidden="true">→</span></Link>
    </Surface>
  </AppShell>;
  const supabase = await serverSupabase();
  const { data: { user } } = await supabase.auth.getUser();
  const acceptanceOnly = slug === "madhouse-gym" && madhousePublicJoiningAcceptanceOnly();
  const acceptanceUserAllowed = Boolean(user?.email_confirmed_at && user.email?.trim().toLowerCase() === MADHOUSE_DAY_PASS_ACCEPTANCE_RECIPIENT);
  if (slug === "madhouse-gym" && acceptanceOnly && !acceptanceUserAllowed) return <AppShell className={`module-page ${styles.joinPage}`}>
    <Image className={styles.availabilityLogo} src="/club-branding/madhouse-club-wide.png" alt="Madhouse Gym" width={1200} height={240} priority />
    <PageHeader title="Online joining is currently unavailable" description="Madhouse is not accepting new online memberships at the moment. Please check back soon." />
    <Surface className={styles.choiceSurface}>
      <h2>Already a Madhouse member?</h2>
      <p>Link your existing membership to your verified R12 account to see your membership and access details.</p>
      <Link className={styles.actionPrimary} href="/member-hub/link">Link my existing membership <span aria-hidden="true">→</span></Link>
    </Surface>
  </AppShell>;
  const { data: orgs } = await supabase.rpc("club_list_joinable_organisations");
  const org = (Array.isArray(orgs) ? orgs as Array<{ id: string; name: string; slug: string }> : []).find(item => item.slug === slug);
  if (!org) notFound();
  if (org.slug === "madhouse-gym" && madhousePublicJoiningEnabled() && org.id !== madhousePublicJoiningOrganisationId()) notFound();
  const [{ data: productData }, { data: locationData }, stateResult, healthResult, screeningResult] = await Promise.all([
    supabase.rpc("club_list_joinable_memberships", { p_organisation_id: org.id }),
    supabase.rpc("club_list_join_locations", { p_organisation_id: org.id }),
    user ? supabase.rpc("club_get_my_join_state", { p_organisation_id: org.id }) : Promise.resolve({ data: null }),
    user?.email_confirmed_at ? supabase.rpc("club_get_current_join_health_declaration", { p_organisation_id: org.id }) : Promise.resolve({ data: null }),
    user?.email_confirmed_at && org.slug === "madhouse-gym" ? supabase.rpc("club_get_current_madhouse_health_screening", { p_organisation_id: org.id }) : Promise.resolve({ data: null }),
  ]);
  const productRows = (Array.isArray(productData) ? productData : []).map(value => { const item = value as Record<string, unknown>; const name = String(item.name); const fixedTermUnit = item.fixed_term_unit === "day" || item.fixed_term_unit === "week" || item.fixed_term_unit === "month" ? item.fixed_term_unit as "day" | "week" | "month" : undefined; return { id: String(item.id), name, kind: String(item.kind ?? "membership"), priceMinor: Number(item.price_minor), joiningFeeMinor: Number(item.joining_fee_minor ?? 0), joiningFeeConfigured: item.joining_fee_configured !== false, checkoutKind: String(item.checkout_kind ?? "one_off"), billing: String(item.billing), terms: membershipRuleSummary(name), promotionTitle: typeof item.promotion_title === "string" ? item.promotion_title : undefined, promotionCampaignKey: typeof item.promotion_campaign_key === "string" ? item.promotion_campaign_key : undefined, promotionFirstPeriodMinor: item.promotion_first_period_minor == null ? undefined : Number(item.promotion_first_period_minor), promotionStartsAt: typeof item.promotion_starts_at === "string" ? item.promotion_starts_at : undefined, promotionEndsAt: typeof item.promotion_ends_at === "string" ? item.promotion_ends_at : undefined, promotionAvailable: item.promotion_available === true, promotionGoodieBagUntil: typeof item.promotion_goodie_bag_until === "string" ? item.promotion_goodie_bag_until : undefined, ...(item.duration_days != null ? { durationDays: Number(item.duration_days) } : {}), ...(item.fixed_term_value != null ? { fixedTermValue: Number(item.fixed_term_value) } : {}), ...(fixedTermUnit ? { fixedTermUnit } : {}) }; });
  const paypalReadyIds = await listPayPalCheckoutReadyProductIds(org.id, productRows.map(product => product.id));
  const products = productRows.map(product => ({ ...product, paypalCheckoutAvailable: paypalReadyIds.has(product.id) }));
  const locations = (Array.isArray(locationData) ? locationData : []).map(value => ({ id: String(value.id), name: String(value.name) }));
  const healthValue = healthResult.data && typeof healthResult.data === "object" ? healthResult.data as Record<string, unknown> : null;
  const healthDeclaration = healthValue && typeof healthValue.id === "string" && typeof healthValue.title === "string" && typeof healthValue.body === "string"
    ? { id: healthValue.id, title: healthValue.title, body: healthValue.body, required: healthValue.required_for_joining === true }
    : undefined;
  const screeningValue = screeningResult.data && typeof screeningResult.data === "object" ? screeningResult.data as Record<string, unknown> : null;
  const screening = screeningValue && typeof screeningValue.id === "string" && typeof screeningValue.declaration_id === "string" && Array.isArray(screeningValue.questions)
    ? { id: screeningValue.id, version: String(screeningValue.version ?? ""), title: String(screeningValue.title ?? ""), questions: screeningValue.questions.filter((q): q is { key: string; text: string } => Boolean(q && typeof q === "object" && typeof (q as { key?: unknown }).key === "string" && typeof (q as { text?: unknown }).text === "string")), declarationId: String(screeningValue.declaration_id), sourceReference: String(screeningValue.source_reference ?? ""), storageAllowed: screeningValue.encrypted_answer_storage_enabled === true }
    : undefined;
  const publicSearch = await searchParams;
  if (org.slug === "madhouse-gym" && madhousePublicJoiningEnabled()) {
    const programmeContinuation = publicSearch?.programme === "transformation-2027";
    const publicProducts = productRows.filter(product => programmeContinuation && org.slug === "madhouse-gym" ? product.kind === "membership" && !["day_pass", "week_pass"].includes(product.checkoutKind) && !/family/i.test(product.name) : acceptanceOnly
      ? product.priceMinor === 500 && product.durationDays === 1 && product.checkoutKind !== "monthly_recurring" && !/family/i.test(product.name)
      : !/family/i.test(product.name));
    if (acceptanceOnly && publicProducts.length !== 1) return <AppShell className={`module-page ${styles.joinPage}`}>
      <Image className={styles.availabilityLogo} src="/club-branding/madhouse-club-wide.png" alt="Madhouse Gym" width={1200} height={240} priority />
      <PageHeader title="Day Pass acceptance is unavailable" description="The approved £5 Day Pass is not available in the current Production catalogue. No payment can be started." />
    </AppShell>;
    const current = stateResult.data && typeof stateResult.data === "object" ? stateResult.data as Record<string, unknown> : null;
    const currentState = current && (!publicSearch?.request_id || current.id === publicSearch.request_id) ? {
      id: String(current.id ?? ""), status: String(current.status ?? ""), payment_state: String(current.payment_state ?? ""), product_name: String(current.product_name ?? ""),
      checkout_kind: String(current.checkout_kind ?? ""), upfront_payment_state: String(current.upfront_payment_state ?? ""), recurring_authority_state: String(current.recurring_authority_state ?? ""), paid_through_at: String(current.paid_through_at ?? ""),
      stripe_checkout_ready: current.stripe_checkout_ready === true,
    } : null;
    const account = user?.email_confirmed_at && user.email ? {
      email: user.email,
      firstName: typeof user.user_metadata?.first_name === "string" ? user.user_metadata.first_name : "",
      lastName: typeof user.user_metadata?.last_name === "string" ? user.user_metadata.last_name : "",
    } : undefined;
    const membershipTerms = readMadhouseMembershipAgreement() ?? undefined;
    return <MadhousePublicJoin organisationId={org.id} products={publicProducts} locations={locations} initialState={currentState} initialProductId={publicSearch?.product} billing={publicSearch?.billing} account={account} programmeContinuation={programmeContinuation} healthDeclaration={healthDeclaration} screening={screening} membershipTerms={membershipTerms} />;
  }
  if (user?.email_confirmed_at) await autoLinkVerifiedMadhouseMember(supabase, org, user);
  const returnTo = `/join/${encodeURIComponent(org.slug)}`;
  const billing = (await searchParams)?.billing;
  const paymentNotice = billing === "paypal-cancelled"
    ? "PayPal checkout was closed. If you approved a payment, it will appear here only after verified confirmation."
    : billing === "paypal-pending"
      ? "PayPal is still confirming the payment. Membership access stays inactive until confirmation is received."
      : undefined;
  return <AppShell className={`module-page ${styles.joinPage}`}><div className={styles.brand}><BrandLockup compact/><span><strong>R12 × MADHOUSE</strong><small>ROTHERHAM · CARLTON</small></span></div><PageHeader eyebrow="MADHOUSE MEMBERSHIP" title={`Join ${org.name}`} description="Choose the membership that suits you. Your R12 account keeps everything together, on any device." />{org.slug === "madhouse-gym" && user?.email_confirmed_at ? <p className={styles.catalogueNote}>Already a Madhouse member? <Link href="/member-hub/link">Link your existing membership</Link> before starting a new one.</p> : null}
    {org.slug === "madhouse-gym" ? <Surface className={styles.choiceSurface}><span className="eyebrow">SHARED MEMBERSHIP</span><h2>Family Membership</h2><p>Contact us for pricing and details. Family memberships are arranged directly with Madhouse and are not available for automatic online checkout.</p></Surface> : null}
    {!user ? <Surface className={styles.choiceSurface}><h2>How would you like to continue?</h2><p className={styles.choiceIntro}>New to Madhouse? Start your membership below. Already a member? Link your existing membership to R12.</p><div className={styles.actions}><Link className={`${styles.action} ${styles.actionPrimary}`} href={`/account?mode=signUp&next=${encodeURIComponent(returnTo)}`}><strong>Join Madhouse</strong><small>Create your personal R12 account</small><span aria-hidden="true">›</span></Link><Link className={styles.action} href={`/account?mode=signIn&next=${encodeURIComponent("/member-hub/link")}`}><strong>Already a member</strong><small>Activate your existing membership</small><span aria-hidden="true">›</span></Link><Link className={styles.signIn} href={`/account?mode=signIn&next=${encodeURIComponent(returnTo)}`}>Sign in to continue an application <span aria-hidden="true">→</span></Link></div><p className={styles.catalogueNote}>Membership options and prices are provided by Madhouse.</p></Surface>
      : !user.email_confirmed_at ? <Surface className={styles.choiceSurface}><h2>Verify your email</h2><p>Enter the six-digit code sent by R12. Membership cannot be linked or activated until your account email is verified.</p><Link className={styles.signIn} href={authVerificationHref("training", returnTo, user.email ?? "")}>Enter verification code <span aria-hidden="true">→</span></Link></Surface>
      : <ClubJoiningForm organisationId={org.id} products={products} locations={locations} accountEmail={user.email ?? ""} initialState={(stateResult.data ?? null) as never} paymentNotice={paymentNotice} healthDeclaration={healthDeclaration} />}
  </AppShell>;
}
