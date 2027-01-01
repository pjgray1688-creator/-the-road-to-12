"use client";

import { createElement, useEffect, useState } from "react";
import Image from "next/image";
import Link from "next/link";
import { browserSupabase } from "@/lib/supabase-browser";
import { AUTH_PASSWORD_MAX_LENGTH, AUTH_PASSWORD_MIN_LENGTH, authPasswordIssueMessage, validateAuthPassword } from "@/lib/auth-password-policy";
import { PasswordRequirements } from "@/components/password-requirements";
import { SocialAuthButtons } from "@/components/social-auth-buttons";
import { membershipPaidThroughDate } from "@/lib/club-date-display";
import { madhouseJoinReturnPath, verifiedMadhouseJoinFields } from "@/lib/madhouse-join-return";
import { isGoodieBagCompletionEligible, isMembershipPromotionActive } from "@/lib/madhouse-new-year-offer";
import { getCurrentJoinHealthDeclaration, getCurrentMadhouseHealthScreening, retryJoinPaymentAction, startClubJoiningAction } from "@/app/club/join/actions";
import { MadhouseCouplesApplicant } from "@/components/madhouse-couples-applicant";
import { isMadhouseFlashSaleLive, isMadhouseFlashSaleProduct, madhouseFlashSaleCommitmentEndLabel, madhouseFlashSaleMinimumTotalMinor } from "@/lib/madhouse-new-year-flash-sale";
import { madhouseJoinResumeStep } from "@/lib/madhouse-join-resume";
import { MADHOUSE_READINESS_QUESTIONS, MADHOUSE_SCREENING_SOURCE_URL, readinessGuidance, readinessNeedsAdvice, type ReadinessAnswers, type ReadinessAnswer } from "@/lib/madhouse-health-screening-content";
import "./madhouse-public-join.css";

type Product = { id: string; name: string; priceMinor: number; joiningFeeMinor: number; joiningFeeConfigured: boolean; checkoutKind: string; billing: string; terms?: string; durationDays?: number; fixedTermValue?: number; fixedTermUnit?: string; promotionTitle?: string; promotionCampaignKey?: string; promotionFirstPeriodMinor?: number; promotionStartsAt?: string; promotionEndsAt?: string; promotionAvailable?: boolean; promotionGoodieBagUntil?: string };
type Location = { id: string; name: string };
const price = (value: number) => new Intl.NumberFormat("en-GB", { style: "currency", currency: "GBP" }).format(value / 100);
const prettyDate = (value?: string) => { if (!value) return ""; const date = new Date(value); return Number.isFinite(date.getTime()) ? new Intl.DateTimeFormat("en-GB", { dateStyle: "long", timeZone: "Europe/London" }).format(date) : ""; };
const validityDate = (value?: string) => value ? membershipPaidThroughDate(value) : "";

type JoinState = { id: string; status: string; payment_state: string; product_name: string; checkout_kind: string; upfront_payment_state: string; recurring_authority_state: string; stripe_checkout_ready?: boolean; paid_through_at?: string } | null;
type HealthDeclaration = { id: string; title: string; body: string; required: boolean };
type ReadinessScreening = { id: string; version: string; title: string; questions: Array<{ key: string; text: string }>; declarationId: string; sourceReference: string; storageAllowed: boolean };

function agreementInline(text: string) {
  return text.split(/(\*\*.+?\*\*)/g).map((part, index) => part.startsWith("**") && part.endsWith("**")
    ? <strong key={index}>{part.slice(2, -2)}</strong>
    : part);
}

function ReadinessSection({ screening, answers, onChange, storeAnswers, onStoreAnswers, explicitConsent, onExplicitConsent, adviceAcknowledged, onAdviceAcknowledged }: {
  screening: ReadinessScreening; answers: Partial<ReadinessAnswers>; onChange: (value: Partial<ReadinessAnswers> | ((current: Partial<ReadinessAnswers>) => Partial<ReadinessAnswers>)) => void;
  storeAnswers: boolean; onStoreAnswers: (value: boolean) => void; explicitConsent: boolean; onExplicitConsent: (value: boolean) => void;
  adviceAcknowledged: boolean; onAdviceAcknowledged: (value: boolean) => void;
}) {
  const complete = MADHOUSE_READINESS_QUESTIONS.every(question => answers[question.key] === "yes" || answers[question.key] === "no" || answers[question.key] === "unsure");
  const advice = complete && readinessNeedsAdvice(answers as ReadinessAnswers);
  return <section className="mhp-note" aria-labelledby="readiness-heading">
    <h3 id="readiness-heading">{screening.title}</h3>
    <p>Answer each question. This original screening is informed by ACSM preparticipation guidance, but is not a validated instrument, diagnosis, or medical clearance. <a href={MADHOUSE_SCREENING_SOURCE_URL} target="_blank" rel="noreferrer">Read the ACSM source</a>.</p>
    <input type="hidden" name="screeningVersionId" value={screening.id} />
    {screening.questions.map(question => <fieldset key={question.key} className="mhp-readiness-question">
      <legend>{question.text}</legend>
      <div className="mhp-readiness-options">{(["yes", "no", "unsure"] as ReadinessAnswer[]).map(answer => <label key={answer}><input type="radio" name={`health-${question.key}`} required checked={answers[question.key as keyof ReadinessAnswers] === answer} onChange={() => onChange(current => ({ ...current, [question.key as keyof ReadinessAnswers]: answer }))} />{answer === "yes" ? "Yes" : answer === "no" ? "No" : "Unsure"}</label>)}</div>
    </fieldset>)}
    {advice ? <aside role="note"><strong>Further advice is recommended</strong><p>{readinessGuidance(answers as ReadinessAnswers)}</p><label className="mhp-consent"><input type="checkbox" checked={adviceAcknowledged} onChange={event => onAdviceAcknowledged(event.target.checked)} />I understand and will seek appropriate advice before exercising</label></aside> : null}
    {screening.storageAllowed ? <><label className="mhp-consent"><input type="checkbox" checked={storeAnswers} onChange={event => { onStoreAnswers(event.target.checked); if (!event.target.checked) onExplicitConsent(false); }} />Optionally save my answers securely with my member record</label>{storeAnswers ? <><p>Your health answers are sensitive information. They are encrypted, restricted to your member documents and retained under the Madhouse privacy policy.</p><label className="mhp-consent"><input type="checkbox" required checked={explicitConsent} onChange={event => onExplicitConsent(event.target.checked)} />I explicitly consent to storing my encrypted health answers</label></> : <p>You can complete this screening privately. Your answers will not be saved.</p>}</> : <p>Your answers will be used only for this private screening and will not be stored.</p>}
  </section>;
}

function agreementBlocks(content: string) {
  const blocks: React.ReactNode[] = [];
  let paragraph: string[] = [];
  let list: string[] = [];
  const flushParagraph = () => { if (paragraph.length) { blocks.push(<p key={`p-${blocks.length}`}>{agreementInline(paragraph.join(" "))}</p>); paragraph = []; } };
  const flushList = () => { if (list.length) { blocks.push(<ul key={`ul-${blocks.length}`}>{list.map((item, index) => <li key={index}>{agreementInline(item)}</li>)}</ul>); list = []; } };
  for (const line of content.split("\n")) {
    const heading = /^(#{1,3})\s+(.+)$/.exec(line);
    if (heading) { flushParagraph(); flushList(); const tag = heading[1].length === 1 ? "h2" : heading[1].length === 2 ? "h3" : "h4"; blocks.push(createElement(tag, { key: `h-${blocks.length}` }, agreementInline(heading[2]))); continue; }
    if (line.startsWith("- ")) { flushParagraph(); list.push(line.slice(2)); continue; }
    if (!line.trim()) { flushParagraph(); flushList(); continue; }
    flushList(); paragraph.push(line);
  }
  flushParagraph(); flushList();
  return blocks;
}

export function MadhousePublicJoin({ organisationId, products, locations, initialState, initialProductId, billing, account, programmeContinuation = false, healthDeclaration: initialHealthDeclaration, screening: initialScreening, membershipTerms }: { organisationId: string; products: Product[]; locations: Location[]; initialState?: JoinState; initialProductId?: string; billing?: string; account?: { email: string; firstName: string; lastName: string }; programmeContinuation?: boolean; healthDeclaration?: HealthDeclaration; screening?: ReadinessScreening; membershipTerms?: { version: string; url: string; content: string; contentSha256: string; testOnly: boolean; privacyNoticeUrl: string | null } }) {
  const [product, setProduct] = useState<Product | null>(() => initialState
    ? products.find(item => item.name === initialState.product_name) ?? null
    : products.find(item => item.id === initialProductId) ?? null);
  const [step, setStep] = useState(() => madhouseJoinResumeStep(initialState));
  const [fields, setFields] = useState<Record<string, string>>((): Record<string, string> => account ? { email: account.email, emailConfirm: account.email, firstName: account.firstName, lastName: account.lastName } : {});
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [resendAt, setResendAt] = useState(0);
  const [otpType, setOtpType] = useState<"signup" | "magiclink">("signup");
  const [clock, setClock] = useState(0);
  const [offerClock, setOfferClock] = useState(0);
  const [requestId, setRequestId] = useState(initialState?.id ?? "");
  const [healthDeclaration, setHealthDeclaration] = useState<HealthDeclaration | undefined>(initialHealthDeclaration);
  const [screening, setScreening] = useState<ReadinessScreening | undefined>(initialScreening);
  const [readinessAnswers, setReadinessAnswers] = useState<Partial<ReadinessAnswers>>({});
  const [storeHealthAnswers, setStoreHealthAnswers] = useState(false);
  const [explicitHealthDataConsent, setExplicitHealthDataConsent] = useState(false);
  const [healthAdviceAcknowledged, setHealthAdviceAcknowledged] = useState(false);
  const [restored, setRestored] = useState(Boolean(initialState));
  const selectedProductId = product?.id ?? initialProductId;
  const joinReturnPath = madhouseJoinReturnPath(selectedProductId, programmeContinuation);
  useEffect(() => { const refresh = () => setOfferClock(Date.now()); refresh(); const timer = window.setInterval(refresh, 1_000); return () => window.clearInterval(timer); }, []);
  useEffect(() => {
    if (initialState) return;
    const timer = window.setTimeout(() => {
      try {
        const saved = JSON.parse(sessionStorage.getItem("madhouse.join.progress") ?? "null") as { productId?: string; fields?: Record<string, string>; step?: string } | null;
        const selected = products.find(item => item.id === initialProductId)
          ?? products.find(item => item.id === saved?.productId);
        setProduct(selected ?? null);
        if (account) {
          setFields(verifiedMadhouseJoinFields(account, saved?.fields));
          setStep(selected ? "details" : "products");
        } else {
          if (saved?.fields) setFields(saved.fields);
          if (["account", "verify", "details"].includes(saved?.step ?? "")) setStep(saved!.step as "account" | "verify" | "details");
        }
      } catch { sessionStorage.removeItem("madhouse.join.progress"); }
      setRestored(true);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [account, initialProductId, initialState, products]);
  useEffect(() => {
    if (!restored || step === "success" || step === "payment") return;
    const safeFields = Object.fromEntries(Object.entries(fields).filter(([key]) => !["password", "passwordConfirm", "otp"].includes(key)));
    sessionStorage.setItem("madhouse.join.progress", JSON.stringify({ productId: product?.id, fields: safeFields, step }));
  }, [fields, product, restored, step]);
  useEffect(() => {
    if (step !== "verify") return;
    const initial = window.setTimeout(() => setClock(Date.now()), 0);
    const timer = window.setInterval(() => setClock(Date.now()), 1000);
    return () => { window.clearTimeout(initial); window.clearInterval(timer); };
  }, [step]);
  const set = (key: string, value: string) => setFields(current => ({ ...current, [key]: value }));
  const type = (item: Product) => item.checkoutKind === "monthly_recurring" ? "MONTHLY MEMBERSHIP" : item.checkoutKind === "day_pass" ? "DAY PASS" : item.checkoutKind === "week_pass" ? "WEEK PASS" : item.checkoutKind === "annual_one_off" ? "FIXED TERM" : "MEMBERSHIP";
  const offerProducts = products.filter(item => item.promotionFirstPeriodMinor !== undefined && item.promotionStartsAt);
  const offerStandard = offerProducts.find(item => item.name === "Standard Monthly");
  const offerConcession = offerProducts.find(item => item.name === "Concession Monthly");
  const offerCouples = offerProducts.find(item => item.name === "Couples Membership");
  const flashSaleLive = Boolean(offerClock && isMadhouseFlashSaleLive(offerClock)
    && offerProducts.some(item => item.promotionCampaignKey === "2027-new-years-day-flash"));
  const isPromoLive = (item: Product) => Boolean(offerClock && item.promotionTitle && isMembershipPromotionActive(offerClock, item.promotionStartsAt ?? "", item.promotionEndsAt ?? ""));
  const earlyBird = Boolean(offerClock && offerStandard && isGoodieBagCompletionEligible(offerClock, offerStandard.promotionGoodieBagUntil ?? "2027-01-01T00:00:00Z"));
  const offerLive = Boolean(offerClock && offerProducts.some(item => isMembershipPromotionActive(offerClock, item.promotionStartsAt ?? "", item.promotionEndsAt ?? "")));
  const offerDueNow = (item?: Product) => item && isPromoLive(item) && item.promotionFirstPeriodMinor !== undefined ? item.promotionFirstPeriodMinor : item?.priceMinor ?? 0;
  const joiningFeeDue = (item?: Product) => item && isPromoLive(item) ? 0 : item?.joiningFeeMinor ?? 0;
  const flashSaleCheckout = Boolean(product && flashSaleLive
    && product.promotionCampaignKey === "2027-new-years-day-flash" && isMadhouseFlashSaleProduct(product.name));
  const flashSaleTotal = product ? madhouseFlashSaleMinimumTotalMinor(product.priceMinor) : 0;
  const joiningFeeUnavailable = Boolean(product && ["monthly_recurring", "annual_one_off"].includes(product.checkoutKind) && !product.joiningFeeConfigured && !isPromoLive(product));
  async function register(event: React.FormEvent) {
    event.preventDefault();
    const passwordIssue = validateAuthPassword(fields.password ?? "", fields.passwordConfirm ?? "");
    if (passwordIssue) { setError(authPasswordIssueMessage(passwordIssue)); return; }
    setBusy(true); setError("");
    try {
      const response = await fetch("/api/public/madhouse/join/otp", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ firstName: fields.firstName, lastName: fields.lastName, email: fields.email.trim().toLowerCase(), password: fields.password }) });
      const result = await response.json();
      if (!response.ok) { setError(result.error ?? "Verification could not start."); return; }
      setOtpType(result.otpType === "magiclink" ? "magiclink" : "signup");
      set("email", fields.email.trim().toLowerCase()); setResendAt(Date.now() + 60_000); setStep("verify");
    } catch { setError("Verification could not start. Please retry."); } finally { setBusy(false); }
  }
  async function resend() {
    if (clock < resendAt) return;
    setBusy(true); setError("");
    try {
      const response = await fetch("/api/public/madhouse/join/otp", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ firstName: fields.firstName, lastName: fields.lastName, email: fields.email, password: fields.password, resend: true }) });
      const result = await response.json();
      if (!response.ok) setError(result.error ?? "A new code could not be sent."); else { setOtpType("magiclink"); setResendAt(Date.now() + 60_000); }
    } catch { setError("A new code could not be sent. Try again shortly."); } finally { setBusy(false); }
  }
  async function verify(event: React.FormEvent) {
    event.preventDefault(); setBusy(true); setError("");
    try {
      const result = await browserSupabase().auth.verifyOtp({ email: fields.email, token: fields.otp ?? "", type: otpType });
      if (result.error) { setError(result.error.message.toLowerCase().includes("expired") ? "That code has expired. Request a fresh code." : "That code is not valid. Check it and try again."); return; }
      setHealthDeclaration(await getCurrentJoinHealthDeclaration(organisationId) ?? undefined);
      setScreening(await getCurrentMadhouseHealthScreening(organisationId) ?? undefined);
      setStep("details");
    } finally { setBusy(false); }
  }
  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (!product) return; setBusy(true); setError("");
    try {
      const form = new FormData(event.currentTarget);
      const answersComplete = Boolean(screening && MADHOUSE_READINESS_QUESTIONS.every(question => readinessAnswers[question.key] === "yes" || readinessAnswers[question.key] === "no" || readinessAnswers[question.key] === "unsure"));
      const answers = answersComplete ? readinessAnswers as ReadinessAnswers : undefined;
      const requiresAdvice = answers ? readinessNeedsAdvice(answers) : false;
      const isCouples = /couples/i.test(product.name);
      const secondMember = isCouples ? (() => {
        let screeningAnswers: Record<string, "yes" | "no" | "unsure"> = {};
        try { screeningAnswers = JSON.parse(String(form.get("secondScreeningAnswers") ?? "{}")) as Record<string, "yes" | "no" | "unsure">; } catch { screeningAnswers = {}; }
        return { firstName: String(form.get("secondFirstName") ?? "").trim(), lastName: String(form.get("secondLastName") ?? "").trim(), email: String(form.get("secondEmail") ?? "").trim().toLowerCase(), phone: String(form.get("secondPhone") ?? "").trim(), termsAccepted: form.get("secondConsentAttested") === "true", screeningVersionId: String(form.get("secondScreeningVersionId") ?? ""), declarationVersionId: String(form.get("secondDeclarationVersionId") ?? ""), screeningCompleted: form.get("secondScreeningComplete") === "true", screeningAnswers, adviceAcknowledged: form.get("secondAdviceAcknowledged") === "true" };
      })() : undefined;
      if (isCouples && (!secondMember?.firstName || !secondMember.lastName || !secondMember.email || !secondMember.phone || secondMember.email === fields.email.trim().toLowerCase())) { setError("Enter the second member’s separate name, email and mobile number."); return; }
      if (isCouples && (!secondMember?.termsAccepted || !secondMember.screeningCompleted)) { setError("The second member must personally accept the agreement and complete their own health screening."); return; }
      if (screening && !answersComplete) { setError("Answer every health screening question before continuing."); return; }
      if (requiresAdvice && !healthAdviceAcknowledged) { setError(readinessGuidance(answers!)); return; }
      const result = await startClubJoiningAction({ organisationId, productId: product.id, locationId: String(form.get("locationId") ?? "") || undefined, firstName: fields.firstName, lastName: fields.lastName, email: fields.email, phone: String(form.get("phone")), dateOfBirth: String(form.get("dateOfBirth") ?? "") || undefined, addressLine1: String(form.get("addressLine1")), addressLine2: String(form.get("addressLine2") ?? ""), townCity: String(form.get("townCity")), postcode: String(form.get("postcode")), emergencyName: String(form.get("emergencyName")), emergencyPhone: String(form.get("emergencyPhone")), termsAccepted: form.get("terms") === "on", privacyAccepted: form.get("privacy") === "on", flashSaleAccepted: form.get("flashSaleTerms") === "on", privacyNoticeUrl: membershipTerms?.privacyNoticeUrl ?? undefined, marketingConsent: form.get("marketing") === "on", membershipTermsVersion: membershipTerms?.version, membershipTermsUrl: membershipTerms?.url, membershipTermsSha256: membershipTerms?.contentSha256, healthDeclarationVersionId: String(form.get("healthDeclarationVersionId") || "") || undefined, healthDeclarationAccepted: form.get("healthDeclarationAccepted") === "on", screeningVersionId: screening?.id, declarationVersionId: screening?.declarationId, screeningAnswers: answers, storeHealthAnswers, explicitHealthDataConsent, healthAdviceAcknowledged, secondMember, paymentMethod: "card", idempotencyKey: sessionStorage.getItem("madhouse.join.key") ?? crypto.randomUUID() });
      if (!result.ok) { setError(result.error); return; }
      setReadinessAnswers({});
      setExplicitHealthDataConsent(false);
      sessionStorage.setItem("madhouse.join.key", crypto.randomUUID()); setRequestId(result.requestId);
      if (result.status === "active" || result.paymentState === "not_required") { setStep("success"); return; }
      setStep("payment");
    } catch { setError("Your application could not be saved. Please retry."); } finally { setBusy(false); }
  }
  async function pay() {
    if (!requestId) { setError("Return to your details and save the application first."); return; }
    setBusy(true); setError("");
    try { const result = await retryJoinPaymentAction(requestId, "card", programmeContinuation ? "transformation-2027" : undefined); if (!result.ok) setError(result.error); else if (result.url) window.location.assign(result.url); else setError(result.message ?? "Stripe is confirming your payment."); }
    finally { setBusy(false); }
  }
  const field = (label: string, name: string, props: Record<string, string> = {}) => <label>{label}<span className="mhp-input-wrap"><input required name={name} autoComplete={props.autoComplete} type={props.type === "password" && showPassword ? "text" : props.type ?? "text"} pattern={props.pattern} minLength={props.minLength ? Number(props.minLength) : undefined} maxLength={props.maxLength ? Number(props.maxLength) : undefined} value={fields[name] ?? ""} onChange={e => set(name, e.target.value)} />{props.type === "password" ? <button type="button" className="mhp-reveal" aria-label={showPassword ? "Hide password" : "Show password"} onClick={() => setShowPassword(value => !value)}>{showPassword ? "Hide" : "Show"}</button> : null}</span></label>;
  return <main className="mhp-join"><header className="mhp-brand-header"><Image className="mhp-brand-logo" src="/club-branding/madhouse-club-wide.png" alt="Madhouse Gym" width={1717} height={916} priority/><small>ROTHERHAM · CARLTON</small></header><section className="mhp-hero"><h1>Join Madhouse.</h1></section>
    {flashSaleLive ? <section className="mhp-flash-sale" aria-label="New Year's Day flash sale"><div><small>NEW YEAR’S DAY · 1 JANUARY 2027 · BOTH GYMS</small><h2>£1 FIRST<br/><em>MONTH.</em></h2><strong>ZERO JOINING FEE</strong><p>One day only · New members · 12-month minimum membership</p></div><div><h3>Monthly plans</h3><p>Standard £27 · Concession £22 · Off-Peak £14.99 · Couples £45 for two</p><p>Pay £1 today, then the normal monthly price. Your exact 12-month minimum total is shown and accepted before checkout.</p></div></section>
      : offerProducts.length ? <section className="mhp-new-year-offer" aria-label="2027 New Year offer"><div><small>{earlyBird ? "CHRISTMAS EARLY BIRD" : "MADHOUSE 2027 OFFER"}</small><h2>NEW YEAR.<br/><em>NEW YOU.</em></h2><p>Qualifying new members at Rotherham and Carlton.</p></div><div className="mhp-new-year-offer-terms"><strong>{price(offerStandard?.promotionFirstPeriodMinor ?? 1499)} first month</strong><b>ZERO JOINING FEE</b><p>Standard {price(offerStandard?.priceMinor ?? 2700)}/month · Concession {price(offerConcession?.priceMinor ?? 2200)}/month*</p><p>Couples {price(offerCouples?.promotionFirstPeriodMinor ?? 2999)} first month, then {price(offerCouples?.priceMinor ?? 4500)}/month</p>{earlyBird ? <><p className="mhp-offer-gift">FREE GOODIE BAG when you join before New Year’s Day</p><small>Couples receive two goodie bags.</small></> : null}{!offerLive ? <strong className="mhp-offer-starts">Offer starts Christmas Day</strong> : null}<small>*Concession eligibility is checked by Madhouse staff in the gym after joining. Promotional membership prices appear in eligible plan details below.</small></div></section> : null}
    {step === "products" ? <section className="mhp-body"><h2>Find your fit</h2><p>Every eligible membership includes access to Rotherham and Carlton.</p><div className="mhp-products">{products.map(item => <button key={item.id} aria-pressed={product?.id === item.id} className={product?.id === item.id ? "selected" : ""} onClick={() => setProduct(item)}><small>{type(item)}</small><strong>{item.name}</strong><b>{price(item.priceMinor)}{item.checkoutKind === "monthly_recurring" ? " / month" : ""}</b>{item.promotionFirstPeriodMinor !== undefined ? <span>{isPromoLive(item) ? `First month ${price(item.promotionFirstPeriodMinor)}` : `Offer first month ${price(item.promotionFirstPeriodMinor)} · ${prettyDate(item.promotionStartsAt)}`}</span> : null}{item.promotionFirstPeriodMinor !== undefined && isPromoLive(item) ? <span>Then {price(item.priceMinor)} monthly · no joining fee</span> : joiningFeeDue(item) ? <span>Joining fee {price(joiningFeeDue(item))}</span> : null}{flashSaleLive && isMadhouseFlashSaleProduct(item.name) ? <span>12-month minimum · exact total shown before checkout</span> : null}{item.fixedTermValue ? <span>{item.fixedTermValue} {item.fixedTermUnit ?? "month"}{item.fixedTermValue === 1 ? "" : "s"} · one-off</span> : item.durationDays ? <span>{item.durationDays} days access</span> : null}{!item.joiningFeeConfigured ? <span>Online joining is temporarily unavailable.</span> : null}<em>{item.name === "Concession Monthly" ? "Eligibility checked by Madhouse staff in the gym after joining." : item.terms ?? item.billing}</em><i>{product?.id === item.id ? "Selected ✓" : "Choose membership"}</i></button>)}<aside><small>ENQUIRE</small><strong>Family membership</strong><p>Talk with our team about family membership options.</p><a href="mailto:members@r12.live?subject=Family%20membership%20enquiry">Ask about family membership ↗</a></aside></div><button className="mhp-primary" disabled={!product || joiningFeeUnavailable} onClick={() => setStep(account ? "details" : "account")}>Continue with {product?.name ?? "your selection"} →</button></section> : null}
    {step === "account" ? <section className="mhp-body mhp-narrow"><button className="mhp-back" onClick={() => setStep("products")}>← Change membership</button><div className="mhp-selected-membership"><span>{type(product!)}</span><strong>{product?.name}</strong></div><h2>Create your account</h2><p>Create your R12 sign-in to continue. Already have an account? Sign in below and return to this membership.</p><SocialAuthButtons app="club" next={joinReturnPath} /><form className="mhp-form" onSubmit={register}><div className="mhp-grid">{field("First name", "firstName", { autoComplete: "given-name" })}{field("Surname", "lastName", { autoComplete: "family-name" })}</div><div className="mhp-grid">{field("Email", "email", { autoComplete: "email", type: "email" })}{field("Confirm email", "emailConfirm", { autoComplete: "email", type: "email" })}</div>{fields.emailConfirm && fields.email?.toLowerCase() !== fields.emailConfirm.toLowerCase() ? <p className="mhp-error" role="status">Email addresses do not match.</p> : null}<div className="mhp-grid">{field("Password", "password", { autoComplete: "new-password", type: "password", minLength: String(AUTH_PASSWORD_MIN_LENGTH), maxLength: String(AUTH_PASSWORD_MAX_LENGTH) })}{field("Confirm password", "passwordConfirm", { autoComplete: "new-password", type: "password", minLength: String(AUTH_PASSWORD_MIN_LENGTH), maxLength: String(AUTH_PASSWORD_MAX_LENGTH) })}</div><PasswordRequirements password={fields.password ?? ""} />{fields.passwordConfirm ? <p className="mhp-note" role="status" aria-live="polite">{fields.password === fields.passwordConfirm ? "Passwords match." : "Passwords do not match."}</p> : null}<p className="mhp-note">Choose a password you’ll use to sign in to R12 Member.</p>{error ? <p role="alert" className="mhp-error">{error}</p> : null}<button className="mhp-primary" disabled={busy || fields.email?.toLowerCase() !== fields.emailConfirm?.toLowerCase() || validateAuthPassword(fields.password ?? "", fields.passwordConfirm ?? "") !== null}>{busy ? "Sending code…" : "Continue and verify email →"}</button></form><p className="mhp-note">Already use R12? <Link href={`/account?mode=signIn&next=${encodeURIComponent(joinReturnPath)}`}>Sign in to continue</Link></p></section> : null}
    {step === "verify" ? <section className="mhp-body mhp-narrow"><h2>Verify your email</h2><p>Enter the one-time code sent to <b>{fields.email}</b>.</p><form className="mhp-form" onSubmit={verify}><label>Verification code<input required inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} value={fields.otp ?? ""} onChange={e => set("otp", e.target.value.replace(/\D/g, "").slice(0, 6))} onPaste={e => { e.preventDefault(); set("otp", e.clipboardData.getData("text").replace(/\D/g, "").slice(0, 6)); }} /></label>{error ? <p role="alert" className="mhp-error">{error}</p> : null}<button className="mhp-primary" disabled={busy || fields.otp?.length !== 6}>{busy ? "Verifying…" : "Verify and continue →"}</button></form><button className="mhp-back" disabled={busy || clock < resendAt} onClick={() => void resend()}>{clock < resendAt ? "Resend code in " + Math.ceil((resendAt - clock) / 1000) + " seconds" : "Resend code"}</button><button className="mhp-back" onClick={() => setStep("account")}>Change email address</button></section> : null}
    {step === "details" ? <section className="mhp-body mhp-details"><h2>Your details</h2><p>Check your account details, then complete the information needed for your membership.</p><form className="mhp-form" onSubmit={save}><section className="mhp-form-section"><h3>Account details</h3>{fields.firstName.trim() && fields.lastName.trim() ? <div className="mhp-confirmed-identity"><span>Member name</span><strong>{[fields.firstName, fields.lastName].join(" ")}</strong><span>Verified email</span><strong>{fields.email}</strong><p>These details come from your verified R12 account and will be saved with this membership.</p></div> : <div className="mhp-name-completion"><p>Complete the missing name details for your verified account. This name will be saved with your membership.</p><div className="mhp-grid">{field("First name", "firstName", { autoComplete: "given-name" })}{field("Surname", "lastName", { autoComplete: "family-name" })}</div><p>Verified email: <strong>{fields.email}</strong></p></div>}<div className="mhp-grid">{field("Mobile", "phone", { autoComplete: "tel", type: "tel", pattern: "^(?:\\+44|0)\\s?7(?:\\d\\s?){9}$" })}<label>Date of birth (if required)<span className="mhp-input-wrap"><input type="date" name="dateOfBirth" value={fields.dateOfBirth ?? ""} onChange={e => set("dateOfBirth", e.target.value)} autoComplete="bday" /></span></label></div></section><section className="mhp-form-section"><h3>Home gym preference</h3><p>Optional. Both Rotherham and Carlton remain available with your membership.</p><label>Preferred home gym<select name="locationId" defaultValue=""><option value="">No preference</option>{locations.map(location => <option key={location.id} value={location.id}>{location.name}</option>)}</select></label></section>{product && /couples/i.test(product.name) && screening ? <MadhouseCouplesApplicant screening={screening} /> : null}<section className="mhp-form-section"><h3>Address</h3><div className="mhp-grid">{field("Address line 1", "addressLine1", { autoComplete: "address-line1" })}{field("Address line 2 (optional)", "addressLine2", { autoComplete: "address-line2" })}</div><div className="mhp-grid">{field("Town or city", "townCity", { autoComplete: "address-level2" })}{field("Postcode", "postcode", { autoComplete: "postal-code" })}</div></section><section className="mhp-form-section"><h3>Emergency contact</h3><div className="mhp-grid">{field("Name", "emergencyName", { autoComplete: "off" })}{field("Telephone", "emergencyPhone", { type: "tel", autoComplete: "tel" })}</div></section>{screening ? <ReadinessSection screening={screening} answers={readinessAnswers} onChange={setReadinessAnswers} storeAnswers={storeHealthAnswers} onStoreAnswers={setStoreHealthAnswers} explicitConsent={explicitHealthDataConsent} onExplicitConsent={setExplicitHealthDataConsent} adviceAcknowledged={healthAdviceAcknowledged} onAdviceAcknowledged={setHealthAdviceAcknowledged} /> : null}{!screening ? <p className="mhp-error" role="status">The Madhouse health screening is not available. Joining is paused until the approved screening is configured.</p> : null}{healthDeclaration ? <section className="mhp-note">{healthDeclaration.title.trim().toLocaleLowerCase("en-GB") !== screening?.title.trim().toLocaleLowerCase("en-GB") ? <h3>{healthDeclaration.title}</h3> : null}<p style={{ whiteSpace: "pre-wrap" }}>{healthDeclaration.body}</p><input type="hidden" name="healthDeclarationVersionId" value={healthDeclaration.id} /><label className="mhp-consent"><input type="checkbox" name="healthDeclarationAccepted" required={healthDeclaration.required} />I have read and {healthDeclaration.required ? "accept" : "acknowledge"} this declaration</label></section> : null}{membershipTerms?.testOnly ? <p className="mhp-error" role="note">Preview test only — this agreement content is not for a public launch.</p> : null}{membershipTerms ? <details className="mhp-note"><summary>Read the complete Madhouse membership agreement · {membershipTerms.version}</summary><p>This exact agreement text and its version will be recorded with your membership acceptance.</p><div className="mhp-agreement-content">{agreementBlocks(membershipTerms.content)}</div><p><a href={membershipTerms.url} target="_blank" rel="noreferrer">Open the published agreement reference</a></p></details> : null}<div className="mhp-consent"><label><input required type="checkbox" name="terms" disabled={!membershipTerms} />I accept the {membershipTerms ? <a href={membershipTerms.url} target="_blank" rel="noreferrer">Madhouse membership agreement · {membershipTerms.version}{membershipTerms.testOnly ? " · TEST ONLY" : ""}</a> : <span>Madhouse membership agreement unavailable</span>}</label><label><input required type="checkbox" name="privacy" disabled={!membershipTerms?.privacyNoticeUrl} />I have read the {membershipTerms?.privacyNoticeUrl ? <a href={membershipTerms.privacyNoticeUrl} target="_blank" rel="noreferrer">Madhouse privacy notice</a> : <span>Madhouse privacy notice unavailable</span>}</label><p className="mhp-note">Your membership contract is with Madhouse Franchise Limited (company number 17383077), registered office: Madhouse Gym, Greasbrough Street, Rotherham, South Yorkshire, England, S60 1RF.</p><p>The R12 Member service is also subject to the separate <a href="/terms" target="_blank" rel="noreferrer">R12 Terms of Use</a>.</p><label><input type="checkbox" name="marketing" />Send me Madhouse news and offers (optional)</label></div>{!membershipTerms || !membershipTerms.privacyNoticeUrl ? <p className="mhp-error" role="status">Online payment is paused until the Madhouse membership agreement and privacy notice are configured.</p> : null}{flashSaleCheckout && product ? <label className="mhp-consent mhp-flash-accept"><input required type="checkbox" name="flashSaleTerms" />I accept the 12-month minimum membership commitment for {product.name}: £1 today, then {price(product.priceMinor)} monthly for 11 further payments. Minimum total £{(flashSaleTotal / 100).toFixed(2)}. Commitment ends {madhouseFlashSaleCommitmentEndLabel(offerClock)}.</label> : null}<section className="mhp-order-summary"><h3>Order summary</h3><div><span>Membership</span><b>{product?.name}</b></div><div><span>Joining fee</span><b>{price(joiningFeeDue(product ?? undefined))}</b></div><div><span>Initial payment due today</span><b>{price(offerDueNow(product ?? undefined) + joiningFeeDue(product ?? undefined))}</b></div><div><span>Billing frequency</span><b>{product?.checkoutKind === "monthly_recurring" ? `Then ${price(product.priceMinor)} monthly` : product?.billing ?? "One-off"}</b></div></section>{error ? <p role="alert" className="mhp-error">{error}</p> : null}<button className="mhp-primary" disabled={busy || !membershipTerms?.privacyNoticeUrl || !screening}>{busy ? "Saving your membership…" : "Continue to payment →"}</button></form></section> : null}
    {step === "payment" ? <section className="mhp-body mhp-narrow"><h2>{billing === "card-cancelled" ? "Checkout not completed" : "Review and pay"}</h2><div className="mhp-order-summary"><h3>Order summary</h3><div><span>Membership</span><b>{product?.name ?? initialState?.product_name}</b></div><div><span>Joining fee</span><b>{price(joiningFeeDue(product ?? undefined))}</b></div><div><span>Initial payment</span><b>{price(product ? offerDueNow(product) + joiningFeeDue(product) : 0)}</b></div><div><span>Billing frequency</span><b>{product?.checkoutKind === "monthly_recurring" ? `Then ${price(product.priceMinor)} monthly` : product?.billing ?? "One-off"}</b></div><p>{initialState?.upfront_payment_state === "confirmed" ? "Card payment confirmed." : "Complete your secure payment to activate your membership."}</p></div>{error ? <p role="alert" className="mhp-error">{error}</p> : null}<button className="mhp-primary" disabled={busy} onClick={() => void pay()}>{busy ? "Connecting to Stripe…" : "Pay securely with Stripe →"}</button><p className="mhp-note">Your membership activates only after verified payment and successful fulfilment.</p></section> : null}
    {step === "success" ? <section className="mhp-body mhp-narrow"><h2>Welcome to Madhouse.</h2><p>Your {product?.name ?? initialState?.product_name} is confirmed. Sign in to R12 Member in your browser for now with the same credentials; your membership is already linked.</p>{product && ["day_pass", "week_pass"].includes(product.checkoutKind) ? <><p>Your temporary access credential is available now from your signed-in account. It is scoped to your pass validity and venue eligibility.{initialState?.paid_through_at ? " Valid through " + validityDate(initialState.paid_through_at) + "." : ""}</p><a className="mhp-primary" href={"/member-hub/access?org=" + encodeURIComponent(organisationId)}>View my access pass →</a></> : product?.checkoutKind === "monthly_recurring" ? <><p>{initialState?.paid_through_at ? "Your next monthly payment is scheduled for " + prettyDate(initialState.paid_through_at) + "." : "Your recurring monthly card payment is active."}</p><a className="mhp-primary" href={programmeContinuation ? "/member-hub/shop?org=" + encodeURIComponent(organisationId) + "&category=Programmes" : "/member-hub"}>{programmeContinuation ? "Continue to programme purchase →" : "Continue to R12 Member →"}</a></> : product?.checkoutKind === "annual_one_off" ? <><p>{initialState?.paid_through_at ? "Your fixed-term membership is valid through " + validityDate(initialState.paid_through_at) + "." : "Your membership follows its configured fixed term."}</p><a className="mhp-primary" href={programmeContinuation ? "/member-hub/shop?org=" + encodeURIComponent(organisationId) + "&category=Programmes" : "/member-hub"}>{programmeContinuation ? "Continue to programme purchase →" : "Continue to R12 Member →"}</a></> : <a className="mhp-primary" href={programmeContinuation ? "/member-hub/shop?org=" + encodeURIComponent(organisationId) + "&category=Programmes" : "/member-hub"}>{programmeContinuation ? "Continue to programme purchase →" : "Continue to R12 Member →"}</a>}</section> : null}
    <footer className="mhp-footer"><span>ROTHERHAM · CARLTON</span><span>Secure membership powered by R12</span><a href="mailto:members@r12.live">Need help?</a></footer></main>;
}
