import { createHash } from "node:crypto";
import { notificationConfig, senderAddress, type NotificationSender } from "./notification-provider";
import { APP_DOWNLOAD_LINKS } from "./app-download-links";
import { rotherhamTemporaryAccessInstructions } from "./madhouse-temporary-access";

export type NotificationTemplateKey =
  | "staff_invitation"
  | "member_activation"
  | "madhouse_member_invitation"
  | "madhouse_join_welcome"
  | "coach_relationship_invite"
  | "join_incomplete"
  | "monthly_payment_failed"
  | "existing_member_payment_setup"
  | "yearly_renewal_1_month"
  | "yearly_renewal_1_week"
  | "yearly_renewal_final_days"
  | "induction_reminder"
  | "order_ready_for_collection"
  | "collection_reminder"
  | "membership_grace_warning"
  | "membership_access_suspended"
  | "class_booking_confirmation"
  | "coaching_update"
  | "gym_announcement"
  | "maintenance_escalation"
  | "schedule_update";

export type NotificationTemplateInput = { templateKey: NotificationTemplateKey; payload: Record<string, unknown> };

const text = (value: unknown, fallback = "") => typeof value === "string" ? value : fallback;
const html = (value: string) => value.replace(/[&<>"']/g, character => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character] ?? character);
const link = (path: string) => `${notificationConfig().appBaseUrl}${path.startsWith("/") ? path : `/${path}`}`;
const memberAppPath = (value: unknown, fallback = "/member-hub/notifications") => typeof value === "string" && value.startsWith("/member-hub/") && !value.startsWith("//") ? value : fallback;
const madhouseSupport = "contact@madhousegym.online";
const appLinks = APP_DOWNLOAD_LINKS.training;
const appStoreBadge = "https://tools.applemediaservices.com/api/badges/download-on-the-app-store/black/en-us?size=250x83";
const playStoreBadge = "https://play.google.com/intl/en_us/badges/static/images/badges/en_badge_web_generic.png";
const appLogos = () => ({ madhouse: link("/club-branding/madhouse-club-wide.png"), r12: link("/brand/r12-club-emblem.png") });

function emailShell(content: string, testMode: boolean, footer: string) {
  const logos = appLogos();
  return `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="margin:0;background:#f2eff6;font-family:Arial,Helvetica,sans-serif;color:#211a2b"><tr><td align="center" style="padding:18px 10px"><table role="presentation" width="600" cellspacing="0" cellpadding="0" border="0" style="width:100%;max-width:600px;background:#ffffff;border:1px solid #e9e3ef;border-radius:14px;overflow:hidden"><tr><td align="center" style="padding:20px 18px;background:#17131f;border-bottom:3px solid #8052d8"><table role="presentation" cellspacing="0" cellpadding="0" border="0"><tr><td align="center" style="padding:0 12px"><img src="${html(logos.madhouse)}" width="208" alt="Madhouse Gym" style="display:block;width:208px;max-width:100%;height:auto;border:0"></td><td style="color:#a991d0;font-size:22px;font-weight:bold">+</td><td align="center" style="padding:0 12px"><img src="${html(logos.r12)}" width="64" alt="R12" style="display:block;width:64px;height:auto;border:0"></td></tr></table><h1 style="margin:18px 0 5px;color:#ffffff;font-size:27px;line-height:1.2;letter-spacing:1px">MADHOUSE JOINS R12</h1><div style="color:#d8c9f3;font-size:13px;letter-spacing:.5px">Rotherham &amp; Carlton</div></td></tr>${testMode ? `<tr><td style="padding:8px 22px;background:#f3effa;color:#5b4778;font-size:11px;font-weight:bold">TEST EMAIL — nothing will be changed</td></tr>` : ""}<tr><td style="padding:24px 22px 10px">${content}</td></tr><tr><td style="padding:16px 22px;background:#f8f6fb;border-top:1px solid #eee9f3;color:#625a6c;font-size:12px;line-height:1.6">${footer}</td></tr></table></td></tr></table>`;
}

function madhouseInvitationEmailShell(content: string, testMode: boolean, footer: string) {
  const logo = appLogos().madhouse;
  return `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="margin:0;background:#f2eff6;font-family:Arial,Helvetica,sans-serif;color:#211a2b"><tr><td align="center" style="padding:18px 10px"><table role="presentation" width="600" cellspacing="0" cellpadding="0" border="0" style="width:100%;max-width:600px;background:#ffffff;border:1px solid #e9e3ef;border-radius:14px;overflow:hidden"><tr><td align="center" style="padding:10px 18px 9px;background:#17131f;border-bottom:3px solid #8052d8"><h1 style="margin:0;color:#ffffff;font-family:'Arial Black',Arial,Helvetica,sans-serif;font-size:24px;line-height:1.12;letter-spacing:.8px;font-weight:800">MADHOUSE GYM</h1><div style="margin-top:2px;color:#d8c9f3;font-size:10px;line-height:1.3;letter-spacing:1px;font-weight:700">ROTHERHAM &amp; CARLTON</div><img src="${html(logo)}" width="164" alt="Combined R12 and Madhouse Gym branding" style="display:block;width:164px;max-width:76%;height:auto;margin:5px auto 0;border:0"></td></tr>${testMode ? `<tr><td style="padding:8px 22px;background:#f3effa;color:#5b4778;font-size:11px;font-weight:bold">TEST EMAIL — nothing will be changed</td></tr>` : ""}<tr><td style="padding:24px 22px 10px">${content}</td></tr><tr><td style="padding:16px 22px;background:#f8f6fb;border-top:1px solid #eee9f3;color:#625a6c;font-size:12px;line-height:1.6">${footer}</td></tr></table></td></tr></table>`;
}

function appDownloadHtml() {
  return `<h2 style="margin:25px 0 10px;color:#211a2b;font-size:15px;letter-spacing:.4px">GET THE R12 MEMBER APP</h2><table role="presentation" cellspacing="0" cellpadding="0" border="0"><tr><td style="padding:0 10px 0 0"><a href="${html(appLinks.apple)}"><img src="${html(appStoreBadge)}" width="150" alt="Download on the App Store" style="display:block;width:150px;height:auto;border:0"></a></td><td><a href="${html(appLinks.googlePlay)}"><img src="${html(playStoreBadge)}" width="170" alt="Get it on Google Play" style="display:block;width:170px;height:auto;border:0"></a></td></tr></table><p style="margin:8px 0;color:#625a6c;font-size:12px;line-height:1.5">App Store: <a href="${html(appLinks.apple)}">${html(appLinks.apple)}</a><br>Google Play: <a href="${html(appLinks.googlePlay)}">${html(appLinks.googlePlay)}</a></p>`;
}

function pounds(minor: unknown, currency: unknown) {
  if (typeof minor !== "number" || !Number.isSafeInteger(minor) || minor < 0) return "Not available";
  const code = typeof currency === "string" && /^[A-Z]{3}$/.test(currency) ? currency : "GBP";
  try { return new Intl.NumberFormat("en-GB", { style: "currency", currency: code }).format(minor / 100); }
  catch { return `${(minor / 100).toFixed(2)} ${code}`; }
}

function localDateTime(value: string) {
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp)
    ? new Intl.DateTimeFormat("en-GB", { dateStyle: "full", timeStyle: "short", timeZone: "Europe/London" }).format(new Date(timestamp))
    : "Unavailable";
}

function validTermsSnapshot(p: Record<string, unknown>) {
  const content = text(p.termsContent);
  const digest = text(p.termsSha256);
  const acceptedAt = text(p.termsAcceptedAt);
  const validTimestamp = Number.isFinite(Date.parse(acceptedAt));
  const actualDigest = content ? createHash("sha256").update(content, "utf8").digest("hex") : "";
  return content.length > 0 && Buffer.byteLength(content, "utf8") <= 60_000 && /^[0-9a-f]{64}$/.test(digest)
    && digest === actualDigest && validTimestamp && text(p.termsVersion).length > 0;
}

function agreementPlainText(content: string) {
  return content.replace(/^#{1,3}\s+/gm, "").replace(/\*\*(.+?)\*\*/g, "$1");
}

function agreementHtml(content: string) {
  const inline = (value: string) => html(value)
    .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
    .replace(/(https:\/\/[^\s<]+)/g, '<a href="$1" style="color:#5c2bbd;overflow-wrap:anywhere">$1</a>');
  const output: string[] = [];
  let paragraph: string[] = [];
  let list: string[] = [];
  const flushParagraph = () => { if (paragraph.length) output.push(`<p style="margin:8px 0;color:#403849;font-size:13px;line-height:1.6">${inline(paragraph.join(" "))}</p>`); paragraph = []; };
  const flushList = () => { if (list.length) output.push(`<ul style="padding-left:20px;margin:8px 0;color:#403849;font-size:13px;line-height:1.6">${list.map(item => `<li style="margin:4px 0">${inline(item)}</li>`).join("")}</ul>`); list = []; };
  for (const line of content.split("\n")) {
    const heading = /^(#{1,3})\s+(.+)$/.exec(line);
    if (heading) { flushParagraph(); flushList(); const size = heading[1].length === 1 ? 18 : heading[1].length === 2 ? 16 : 14; output.push(`<h${heading[1].length} style="margin:20px 0 8px;color:#211a2b;font-size:${size}px;line-height:1.35">${inline(heading[2])}</h${heading[1].length}>`); continue; }
    if (line.startsWith("- ")) { flushParagraph(); list.push(line.slice(2)); continue; }
    if (!line.trim()) { flushParagraph(); flushList(); continue; }
    flushList(); paragraph.push(line);
  }
  flushParagraph(); flushList();
  return output.join("");
}

function renderExistingMemberInvitation(p: Record<string, unknown>, name: string, testMode: boolean) {
  const suppliedUrl = text(p.activationUrl);
  let activationUrl = link("/member-hub/activate");
  try {
    const candidate = new URL(suppliedUrl);
    const token = candidate.searchParams.get("token") ?? new URLSearchParams(candidate.hash.replace(/^#/, "")).get("token") ?? "";
    if (candidate.origin === new URL(notificationConfig().appBaseUrl).origin && candidate.pathname === "/member-hub/activate" && /^[a-f0-9]{64}$/i.test(token)) activationUrl = candidate.toString();
  } catch { /* Keep the safe app link when an invitation URL is absent or untrusted. */ }
  const doorAccessCopy = "You'll notice a Gym Access section within your new app. Once our members have had time to get set up, we'll be switching on our new digital door access system, making it even easier to access the gym. We'll let you know when it's ready to use at your gym. Until then, continue accessing the gym as normal.";
  const copy = `MADHOUSE GYM\nROTHERHAM & CARLTON\n\nHi ${name},\n\nYour gym just got an upgrade.\n\nWelcome to your new member app. You can manage your existing gym membership through R12 Member, with these features included as part of your Madhouse membership.\n\nWHAT CAN YOU DO WITH R12?\n\n- Manage your membership: View your membership details and manage your account.\n- Gym Access: Find updates about digital access in your app.\n- Book your classes: Explore the timetable and book your favourite classes.\n- Shop Madhouse: Browse and purchase products through the club shop.\n- Track your training: Log your workouts, monitor your lifts and track your fitness progress.\n\nYOUR EXISTING MEMBERSHIP AND PAYMENTS\n\nYour current membership and payment arrangements remain unchanged. There is no additional charge to activate your R12 account, and you do not need to join Madhouse again.\n\nACTIVATE YOUR FREE ACCOUNT\n\nUse the secure link below to create your free R12 account, or sign in if you already have one, using the email address registered with your Madhouse membership.\n\nThis will securely link your existing Madhouse membership to your R12 account. Your invitation is valid for seven days.\n\nACTIVATE MY FREE R12 ACCOUNT: ${activationUrl}\n\nGET THE R12 MEMBER APP\n\nApp Store: ${appLinks.apple}\nGoogle Play: ${appLinks.googlePlay}\n\nGYM ACCESS\n\n${doorAccessCopy}\n\nNeed a hand getting set up? Speak to a member of the Madhouse team or email us at ${madhouseSupport}.\n\nSee you in the gym!\n\nThe Madhouse Gym Team`;
  const htmlContent = `<p style="margin:0 0 8px">Hi ${html(name)},</p><p style="margin:0 0 8px;color:#6d28d9;font-size:17px;font-weight:bold">Your gym just got an upgrade.</p><h2 style="margin:0 0 16px;color:#211a2b;font-size:21px">Welcome to your new member app</h2><p style="color:#403849;font-size:15px;line-height:1.65">You can manage your existing gym membership through R12 Member, with these features included as part of your Madhouse membership.</p><h3 style="margin:24px 0 8px;color:#211a2b;font-size:13px;letter-spacing:.8px">WHAT CAN YOU DO WITH R12?</h3><ul style="padding-left:20px;color:#403849;font-size:14px;line-height:1.7"><li><strong>Manage your membership:</strong> View your membership details and manage your account.</li><li><strong>Gym Access:</strong> Find updates about digital access in your app.</li><li><strong>Book your classes:</strong> Explore the timetable and book your favourite classes.</li><li><strong>Shop Madhouse:</strong> Browse and purchase products through the club shop.</li><li><strong>Track your training:</strong> Log your workouts, monitor your lifts and track your fitness progress.</li></ul><h3 style="margin:24px 0 8px;color:#211a2b;font-size:13px;letter-spacing:.8px">YOUR EXISTING MEMBERSHIP AND PAYMENTS</h3><p style="color:#403849;font-size:14px;line-height:1.65">Your current membership and payment arrangements remain unchanged. There is no additional charge to activate your R12 account, and you do not need to join Madhouse again.</p><h3 style="margin:24px 0 8px;color:#211a2b;font-size:13px;letter-spacing:.8px">ACTIVATE YOUR FREE ACCOUNT</h3><p style="color:#403849;font-size:14px;line-height:1.65">Use the secure link below to create your free R12 account, or sign in if you already have one, using the email address registered with your Madhouse membership.</p><p style="color:#403849;font-size:14px;line-height:1.65">This will securely link your existing Madhouse membership to your R12 account. Your invitation is valid for seven days.</p><table role="presentation" cellspacing="0" cellpadding="0" border="0" style="margin:20px 0"><tr><td align="center" bgcolor="#6d28d9" style="border-radius:9px"><a href="${html(activationUrl)}" style="display:inline-block;padding:15px 20px;color:#ffffff;font-size:13px;font-weight:bold;letter-spacing:.4px;text-decoration:none">ACTIVATE MY FREE R12 ACCOUNT</a></td></tr></table><p style="margin:0 0 18px;color:#625a6c;font-size:12px;line-height:1.5">Button not opening? Copy this secure link into your browser:<br><a href="${html(activationUrl)}" style="color:#5c2bbd;word-break:break-all">${html(activationUrl)}</a></p>${appDownloadHtml()}<h3 style="margin:24px 0 8px;color:#211a2b;font-size:13px;letter-spacing:.8px">GYM ACCESS</h3><p style="color:#403849;font-size:14px;line-height:1.65">${html(doorAccessCopy)}</p><p style="color:#403849;font-size:14px;line-height:1.65">Need a hand getting set up? Speak to a member of the Madhouse team or email us at <a href="mailto:${madhouseSupport}">${madhouseSupport}</a>.</p><p style="color:#403849;font-size:14px;line-height:1.65">See you in the gym!<br><strong>The Madhouse Gym Team</strong></p>`;
  const footer = `<strong style="color:#211a2b">Madhouse Gym, Rotherham · Carlton</strong><br><a href="https://madhousegym.online" style="color:#5c2bbd">madhousegym.online</a>`;
  return {
    subject: "Activate your Madhouse Gym Member App today!",
    text: `${testMode ? "TEST EMAIL — nothing will be changed.\n\n" : ""}${copy}\n\nMadhouse Gym, Rotherham · Carlton\nmadhousegym.online`,
    html: madhouseInvitationEmailShell(htmlContent, testMode, footer),
    destination: activationUrl,
  };
}

function renderJoinWelcome(p: Record<string, unknown>, name: string, testMode: boolean) {
  const productName = text(p.productName, "Madhouse membership");
  const currency = text(p.currency, "GBP");
  const recurring = text(p.checkoutKind) === "monthly_recurring";
  const passKind = text(p.checkoutKind);
  const dayPass = passKind === "day_pass";
  const weekPass = passKind === "week_pass";
  const pass = dayPass || weekPass;
  const repeatPass = pass && p.repeatPass === true;
  const acceptedAt = text(p.termsAcceptedAt);
  const acceptedLabel = Number.isFinite(Date.parse(acceptedAt)) ? new Intl.DateTimeFormat("en-GB", { dateStyle: "long", timeStyle: "short", timeZone: "Europe/London" }).format(new Date(acceptedAt)) : "Unavailable";
  const termsValid = validTermsSnapshot(p);
  const termsContent = termsValid ? text(p.termsContent) : "The complete accepted membership agreement is not attached to this test preview. Actual Madhouse welcome email delivery is held unless the immutable accepted agreement is present and verified.";
  const termsVersion = text(p.termsVersion, "Unavailable");
  const termsDigest = text(p.termsSha256);
  const privacyUrl = text(p.privacyNoticeUrl);
  const safePrivacyUrl = (() => { try { const parsed = new URL(privacyUrl); return parsed.protocol === "https:" ? parsed.toString() : ""; } catch { return ""; } })();
  const breakdown = [
    `Product: ${productName}`,
    `Payment received today: ${pounds(p.amountMinor, currency)}`,
    ...(Number(p.joiningFeeMinor) > 0 ? [`Joining fee: ${pounds(p.joiningFeeMinor, currency)}`] : []),
    ...(recurring ? [`First monthly membership payment: ${pounds(p.firstPeriodMinor, currency)}`, `Monthly renewal: ${pounds(p.firstPeriodMinor, currency)}`] : []),
  ];
  if (recurring && text(p.nextPaymentAt)) breakdown.push(`Next payment due: ${text(p.nextPaymentAt)}`);
  if (pass && text(p.membershipStartsAt)) breakdown.push(`Pass starts: ${localDateTime(text(p.membershipStartsAt))}`);
  if (pass && text(p.membershipEndsAt)) breakdown.push(`Pass expires: ${localDateTime(text(p.membershipEndsAt))}`);
  else if (!recurring && text(p.membershipEndsAt)) breakdown.push(`Membership valid until: ${text(p.membershipEndsAt)}`);
  const eligibleVenues = Array.isArray(p.eligibleVenues)
    ? [...new Set(p.eligibleVenues.filter((venue): venue is string => typeof venue === "string" && venue.trim().length > 0).map(venue => venue.trim()))]
    : [];
  const venueLine = eligibleVenues.length ? eligibleVenues.join(" and ") : "See your access page for the venues enabled for this pass";
  const accessUrl = link(text(p.accessUrl, "/member-hub/access"));
  const termsSectionText = repeatPass ? "" : `ACCEPTED MADHOUSE MEMBERSHIP AGREEMENT\nVersion: ${termsVersion}\nAccepted: ${acceptedLabel}\nSHA-256: ${termsDigest || "Not available in this test preview"}\n\n${agreementPlainText(termsContent)}`;
  const subject = dayPass ? "Your Madhouse Gym Day Pass is confirmed" : weekPass ? "Your Madhouse Gym Week Pass is confirmed" : `Welcome to Madhouse Gym — ${productName} confirmed`;
  const intro = pass
    ? `Your payment is confirmed and your ${dayPass ? "Day Pass" : "Week Pass"} is active. This one-off pass is valid for the dates shown below; it does not create a recurring subscription.`
    : "Welcome to Madhouse Gym. Your payment has been verified and your membership is active. Your R12 account was created during joining, and your membership is already linked.";
  const accessCopy = pass
    ? `Your pass is eligible at ${venueLine}. Open the secure access page while signed in to view the current pass credential. The email does not contain a PIN or QR credential. R12 digital doors are not active yet; continue using the gym's current entry arrangements until Madhouse confirms a change. You can buy another Day Pass or Week Pass from the Member app without registering again.`
    : recurring ? "Sign in to R12 Member to view your membership and digital access credential."
      : `Your pass credential is available from your authenticated access page: ${accessUrl}.`;
  const temporaryAccess = !pass ? rotherhamTemporaryAccessInstructions(p.venueName, p.temporaryKeyboxCode) : null;
  const accessText = temporaryAccess ? `${accessCopy}\n\n${temporaryAccess}` : accessCopy;
  const accessHtml = pass
    ? `Your pass is eligible at <strong>${html(venueLine)}</strong>. <a href="${html(accessUrl)}">Open your secure access page</a> while signed in to view its current credential. The email does not contain a PIN or QR credential. R12 digital doors are not active yet; continue using the gym's current entry arrangements until Madhouse confirms a change. You can buy another Day Pass or Week Pass from the Member app without registering again.`
    : recurring ? "Sign in to R12 Member to view your membership and digital access credential."
      : `Your pass credential is ready from your <a href="${html(accessUrl)}">authenticated access page</a>.`;
  const accessHtmlWithTemporary = temporaryAccess ? `${accessHtml}<br><br>${html(temporaryAccess)}` : accessHtml;
  const copy = `Hi ${name},\n\n${pass ? "Thank you for purchasing from Madhouse Gym." : `Welcome to Madhouse Gym — your ${productName} is confirmed.`} ${intro}\n\n${pass ? "PAYMENT AND PASS VALIDITY" : "PAYMENT AND MEMBERSHIP"}\n${breakdown.join("\n")}\n${!pass && text(p.membershipStartsAt) ? `Membership starts: ${text(p.membershipStartsAt)}\n` : ""}\nStripe will send the payment receipt for this card payment separately.\n\nYOUR ACCESS\n${accessText}\n\nGET THE R12 MEMBER APP\nApp Store: ${appLinks.apple}\nGoogle Play: ${appLinks.googlePlay}\n\nPRIVACY\nMadhouse privacy notice: ${safePrivacyUrl || "Please contact Madhouse for the current privacy notice."}\nR12 Terms of Use: ${link("/terms")}\n\n${termsSectionText}\n\nNeed help? ${madhouseSupport}\nThe Madhouse Gym Team`;
  const agreementHtmlSection = repeatPass ? "" : `<h3 style="margin:24px 0 8px;color:#211a2b;font-size:13px">${termsValid ? "YOUR ACCEPTED MADHOUSE MEMBERSHIP AGREEMENT" : "AGREEMENT DELIVERY — TEST PREVIEW ONLY"}</h3><p style="color:#625a6c;font-size:12px;line-height:1.6">Version ${html(termsVersion)} · accepted ${html(acceptedLabel)}${termsDigest ? ` · SHA-256 ${html(termsDigest)}` : ""}</p><div style="overflow-wrap:anywhere;background:#faf9fc;border:1px solid #e9e2f1;border-radius:8px;padding:14px;color:#403849;font-family:Arial,Helvetica,sans-serif;font-size:13px;line-height:1.55">${agreementHtml(termsContent)}</div>`;
  const htmlContent = `<p style="margin:0 0 14px">Hi ${html(name)},</p><h2 style="color:#211a2b">Your ${html(dayPass ? "Day Pass" : weekPass ? "Week Pass" : productName)} is confirmed</h2><p style="color:#403849;font-size:15px;line-height:1.65">${html(intro)}</p><h3 style="margin:22px 0 8px;color:#211a2b;font-size:13px">${pass ? "PAYMENT AND PASS VALIDITY" : "PAYMENT AND MEMBERSHIP"}</h3><table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#faf9fc;border:1px solid #e9e2f1">${breakdown.map(line => `<tr><td style="padding:8px 12px;color:#403849;font-size:14px">${html(line)}</td></tr>`).join("")}${!pass && text(p.membershipStartsAt) ? `<tr><td style="padding:8px 12px;color:#403849;font-size:14px">Membership starts: ${html(text(p.membershipStartsAt))}</td></tr>` : ""}</table><p style="color:#625a6c;font-size:12px;line-height:1.5">Stripe will send the payment receipt for this card payment separately.</p><h3 style="margin:22px 0 8px;color:#211a2b;font-size:13px">YOUR ACCESS</h3><p style="color:#403849;font-size:14px;line-height:1.65">${accessHtmlWithTemporary}</p>${appDownloadHtml()}<h3 style="margin:22px 0 8px;color:#211a2b;font-size:13px">PRIVACY AND SERVICE TERMS</h3><p style="color:#403849;font-size:13px;line-height:1.6">Madhouse Privacy Notice: ${safePrivacyUrl ? `<a href="${html(safePrivacyUrl)}">Read the privacy notice</a>` : "Please contact Madhouse for the current privacy notice."}<br>R12 Terms of Use: <a href="${html(link("/terms"))}">Read the R12 Terms of Use</a></p>${agreementHtmlSection}<p style="color:#403849;font-size:14px;line-height:1.6">Need help? <a href="mailto:${madhouseSupport}">${madhouseSupport}</a><br>The Madhouse Gym Team</p>`;
  return {
    subject,
    text: `${testMode ? "TEST EMAIL — nothing will be changed.\n\n" : ""}${copy}`,
    html: emailShell(htmlContent, testMode, `<strong style="color:#211a2b">Madhouse Gym, Rotherham · Carlton</strong><br><a href="https://madhousegym.online" style="color:#5c2bbd">madhousegym.online</a> · <a href="mailto:${madhouseSupport}" style="color:#5c2bbd">${madhouseSupport}</a>`),
    termsValid,
  };
}

export function renderNotification(input: NotificationTemplateInput) {
  const p = input.payload;
  const name = text(p.name, "there");
  const organisation = text(p.organisationName, "R12");
  const testMode = p.testMode === true;
  const madhouseMemberActivation = input.templateKey === "member_activation" && /madhouse/i.test(organisation);
  let sender: NotificationSender = "members";
  let subject = "A message from R12";
  let body = "Please sign in to R12 to continue.";
  let path = "/account";
  let cta = "Continue to R12";
  let personalityLine = "";
  let heading = "";
  let accessSummary: Array<[string, string]> = [];
  let footerPersonality = "";

  if (input.templateKey === "madhouse_member_invitation") {
    sender = "apparel";
    const rendered = renderExistingMemberInvitation(p, name, testMode);
    return { sender, senderName: "Madhouse Gym", senderAddress: "contact@madhousegym.online", replyTo: { name: "Madhouse Gym", address: "contact@madhousegym.online" }, subject: `${testMode ? "[TEST] " : ""}${rendered.subject}`, cta: "ACTIVATE MY FREE R12 ACCOUNT", destination: rendered.destination, destinationType: "Madhouse membership activation page", text: rendered.text, html: rendered.html };
  }
  if (input.templateKey === "madhouse_join_welcome") {
    sender = "apparel";
    const rendered = renderJoinWelcome(p, name, testMode);
    return { sender, senderName: "Madhouse Gym", senderAddress: "contact@madhousegym.online", replyTo: { name: "Madhouse Gym", address: "contact@madhousegym.online" }, subject: `${testMode ? "[TEST] " : ""}${rendered.subject}`, cta: "Open R12 Member", destination: link("/member-hub"), destinationType: "R12 Member", text: rendered.text, html: rendered.html, termsValid: rendered.termsValid };
  }

  switch (input.templateKey) {
    case "staff_invitation": {
      const role = text(p.role);
      const roleLabel = role === "owner" ? "Owner" : role === "gym_admin" ? "Manager" : role === "trainer" ? "PT / Coach" : role === "gym_staff" ? "Operational Staff" : "Staff";
      const venues = Array.isArray(p.venueNames) ? p.venueNames.filter((value): value is string => typeof value === "string" && value.length > 0) : [];
      const expiry = text(p.expiresAt);
      const expiryLabel = expiry ? new Intl.DateTimeFormat("en-GB", { dateStyle: "long", timeZone: "Europe/London" }).format(new Date(expiry)) : "30 days from issue";
      sender = "staff"; subject = "Your R12 staff access is ready"; personalityLine = `Welcome aboard, ${name}.`; heading = "Your staff access is ready.";
      const rows: Array<[string, string]> = [["Role", roleLabel]];
      if (venues.length) rows.push(["Venues", venues.join(" + ")]);
      if (p.coachEnabled === true || p.coachRequested === true || role === "trainer") rows.push(["Coach/PT", "Enabled"]);
      accessSummary = rows;
      body = `We’ve set you up on R12 for Madhouse Gym.\n\nUse ${text(p.email)} to sign in or create your R12 account, then activate your staff access.\n\nYour invite is valid until ${expiryLabel}.`;
      footerPersonality = "Everything’s ready when you are.";
      path = `/club/staff/claim?grant=${encodeURIComponent(text(p.grantId))}`; cta = "ACTIVATE STAFF ACCESS";
      break;
    }
    case "member_activation":
      subject = madhouseMemberActivation ? "Activate your Madhouse Gym Member App today!" : "Activate your R12 membership account"; personalityLine = "Your gym just got an upgrade."; heading = "Your Madhouse membership is now on R12.";
      body = "You’re already a member — you’re not joining or paying again.\n\nActivate your R12 account to access your membership, training, progress, shop and everything else we’re rolling out.\n\nAlready use R12? Sign in. New to R12? Create an account with the same email address linked to your membership. Once you’re signed in, link your existing Madhouse membership.";
      footerPersonality = "Same gym. Much smarter."; path = "/member-hub/link"; cta = "ACTIVATE MY R12 ACCOUNT"; break;
    case "coach_relationship_invite": {
      const coachName = text(p.coachName, "Your Coach"); const expiry = text(p.expiresAt);
      subject = `${coachName} has invited you to train with them on R12`;
      body = `${coachName} has invited you to connect with them on R12.\n\nR12 keeps your programme, coached sessions and progress together in one place.${p.organisationName ? `\n\nThis connection is through ${text(p.organisationName)}.` : ""}\n\nAccept the invitation to connect your account with ${coachName}.${expiry ? `\n\nThis invitation expires on ${expiry}.` : ""}`;
      path = text(p.invitePath, text(p.claimPath, "/coach/claim")); break;
    }
    case "join_incomplete": subject = "Continue joining Madhouse"; body = "You have a saved Madhouse joining application. Sign in to R12 to continue where you left off."; path = "/join/madhouse"; break;
    case "monthly_payment_failed": sender = "billing"; subject = "Action needed for your Madhouse membership payment"; body = "A recurring monthly payment needs your attention. Sign in to review the outstanding amount and pay securely. Any recovery payment is checked against the current provider retry before checkout."; cta = "PAY NOW"; path = "/member-hub/profile?section=payments"; break;
    case "existing_member_payment_setup": sender = "billing"; subject = "Authorise a payment method for your existing Madhouse membership"; heading = "Your existing membership payment setup"; body = "Use the secure Stripe page to authorise a card for your existing membership. This does not charge you or change your membership. Recurring billing will only begin after a separate, confirmed handover."; cta = "AUTHORISE PAYMENT METHOD"; path = "/account"; break;
    case "yearly_renewal_1_month": sender = "billing"; subject = "Your Madhouse membership renewal is coming up"; body = "Your one-off annual membership is approaching its paid-through date. Sign in to review renewal options."; path = "/member-hub"; break;
    case "yearly_renewal_1_week": sender = "billing"; subject = "One week until your Madhouse membership renewal date"; body = "Your annual membership is due to expire soon. Sign in to review renewal options."; path = "/member-hub"; break;
    case "yearly_renewal_final_days": sender = "billing"; subject = "Your Madhouse membership expires soon"; body = "Your annual membership is in its final renewal window. Sign in to renew if you want uninterrupted access."; path = "/member-hub"; break;
    case "induction_reminder": subject = "Reminder: your Madhouse induction"; body = "You have an upcoming induction booking. Sign in to review the time and venue."; path = "/member-hub"; break;
    case "order_ready_for_collection": subject = "Your Madhouse order is ready for collection"; body = `Your order is ready to collect${p.collectionCode ? ` using collection code ${text(p.collectionCode)}` : ""}.`; path = "/member-hub"; break;
    case "collection_reminder": subject = "Your Madhouse order is waiting for collection"; body = "Your order is still waiting at the selected collection venue. Please collect it when convenient."; path = "/member-hub/orders"; break;
    case "membership_grace_warning": sender = "billing"; subject = "Your Madhouse membership payment needs attention"; body = "A membership payment is outstanding. Review the due date and grace status, then use the secure Pay now option if no provider retry is processing."; cta = "PAY NOW"; path = "/member-hub/profile?section=payments"; break;
    case "membership_access_suspended": sender = "billing"; subject = "Your Madhouse gym access is suspended"; body = "The membership payment remains outstanding after the applicable grace period. Review the outstanding payment and secure recovery option in your Member Area."; cta = "PAY NOW"; path = "/member-hub/profile?section=payments"; break;
    case "class_booking_confirmation": subject = "Your class booking has changed"; body = "Sign in to review your class booking and the latest session details."; path = "/member-hub/classes"; break;
    case "coaching_update": subject = "A coaching update is ready"; body = "A coaching plan or update is available in your R12 account."; path = "/member-hub"; break;
    case "gym_announcement": subject = text(p.title, "Important gym announcement"); body = text(p.body, "There is an important update from your gym."); path = memberAppPath(p.href); break;
    case "maintenance_escalation": sender = "staff"; subject = `${organisation} maintenance issue needs review`; body = `A ${text(p.priority, "reported")} issue${p.assetName ? ` with ${text(p.assetName)}` : ""} has been reported at ${text(p.locationName, "a venue")}.`; path = `/club/checks?org=${encodeURIComponent(text(p.organisationId))}`; break;
    case "schedule_update": {
      const action = text(p.eventType, "updated"); const verb = action === "cancelled" ? "cancelled" : action === "booked" ? "booked" : "updated";
      subject = `Your ${text(p.kind, "schedule item")} has been ${verb}`;
      body = `${text(p.title, "Your appointment")} · ${text(p.startsAt)}${p.location ? ` · ${text(p.location)}` : ""}. View your schedule in R12.`; path = "/member-hub/schedule"; break;
    }
  }

  const greeting = `Hi ${name},`;
  let url = link(path);
  if (input.templateKey === "existing_member_payment_setup") {
    try { const candidate = new URL(text(p.checkoutUrl)); if (candidate.protocol === "https:" && candidate.hostname === "checkout.stripe.com") url = candidate.toString(); } catch { /* Keep the safe account fallback when a link is untrusted. */ }
  }
  const testPrefix = testMode ? "[TEST] " : "";
  const textFooter = madhouseMemberActivation ? "Madhouse Gym, Rotherham · Carlton\nmadhousegym.online" : "R12 × MADHOUSE\nYour club. Your progress.";
  const textContent = `${testMode ? "TEST EMAIL — nothing will be changed.\n\n" : ""}${heading ? `${personalityLine}\n\n${heading}\n\n` : `${greeting}\n\n`}${accessSummary.length ? `YOUR ACCESS\n${accessSummary.map(([label, value]) => `${label}: ${value}`).join("\n")}\n\n` : ""}${body}\n\n${cta}: ${url}\n\n${footerPersonality ? `${footerPersonality}\n\n` : ""}${textFooter}`;
  const logoUrl = link("/club-branding/madhouse-club-wide.png");
  const contentHtml = heading
    ? `<p style="margin:0 0 14px;color:#6d28d9;font-size:15px;font-style:italic">${html(personalityLine)}</p><h1 style="margin:0 0 18px;color:#211a2b;font-size:25px;line-height:1.2">${html(heading)}</h1>${accessSummary.length ? `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin:0 0 20px;border:1px solid #e9e2f1;border-radius:12px;background:#faf9fc"><tr><td colspan="2" style="padding:14px 16px 8px;color:#6d28d9;font-size:11px;font-weight:bold;letter-spacing:1.5px">YOUR ACCESS</td></tr>${accessSummary.map(([label, value]) => `<tr><td style="padding:7px 16px;color:#675e70;font-size:13px">${html(label)}</td><td align="right" style="padding:7px 16px;color:#211a2b;font-size:14px;font-weight:bold">${html(value)}</td></tr>`).join("")}<tr><td colspan="2" style="height:8px"></td></tr></table>` : ""}<p style="margin:0;color:#403849;font-size:15px;line-height:1.65;white-space:pre-line">${html(body)}</p>`
    : `<p style="margin:0 0 16px">${html(greeting)}</p><p style="margin:0;color:#403849;font-size:15px;line-height:1.65;white-space:pre-line">${html(body)}</p>`;
  const genericHtml = `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="margin:0;background:#f2eff6;font-family:Arial,Helvetica,sans-serif;color:#211a2b"><tr><td align="center" style="padding:18px 10px"><table role="presentation" width="600" cellspacing="0" cellpadding="0" border="0" style="width:100%;max-width:600px;background:#ffffff;border:1px solid #e9e3ef;border-radius:14px;overflow:hidden"><tr><td align="center" style="padding:18px 22px 16px;background:#17131f;border-bottom:3px solid #8052d8"><img src="${html(logoUrl)}" width="220" alt="R12 × Madhouse Gym" style="display:block;width:220px;max-width:100%;height:auto;border:0"><div style="margin-top:10px;color:#ffffff;font-size:15px;font-weight:bold;letter-spacing:1px">R12 × MADHOUSE</div><div style="margin-top:4px;color:#d8c9f3;font-size:10px;font-weight:bold;letter-spacing:1.5px">MADHOUSE · ROTHERHAM · CARLTON</div></td></tr>${testMode ? `<tr><td style="padding:8px 22px;background:#f3effa;color:#5b4778;font-size:11px;font-weight:bold;letter-spacing:.3px">TEST EMAIL — nothing will be changed</td></tr>` : ""}<tr><td style="padding:24px 22px 10px">${contentHtml}<table role="presentation" cellspacing="0" cellpadding="0" border="0" style="margin:22px 0 0"><tr><td align="center" bgcolor="#6d28d9" style="border-radius:9px"><a href="${html(url)}" style="display:inline-block;min-height:48px;padding:15px 20px;box-sizing:border-box;color:#ffffff;font-size:13px;font-weight:bold;letter-spacing:.5px;text-decoration:none">${html(cta)}</a></td></tr></table><p style="margin:13px 0 0;color:#665d6e;font-size:12px;line-height:1.5">Button not opening? Copy this link into your browser:<br><a href="${html(url)}" style="color:#5c2bbd;word-break:break-all">${html(url)}</a></p></td></tr><tr><td style="padding:16px 22px;background:#f8f6fb;border-top:1px solid #eee9f3;color:#625a6c;font-size:12px;line-height:1.6"><div style="margin-bottom:7px;color:#6d28d9;font-style:italic">${html(footerPersonality || "")}</div><strong style="color:#211a2b">R12 × MADHOUSE</strong><br>Your club. Your progress.</td></tr></table></td></tr></table>`;
  const memberActivationContent = `${contentHtml}<table role="presentation" cellspacing="0" cellpadding="0" border="0" style="margin:22px 0 0"><tr><td align="center" bgcolor="#6d28d9" style="border-radius:9px"><a href="${html(url)}" style="display:inline-block;min-height:48px;padding:15px 20px;box-sizing:border-box;color:#ffffff;font-size:13px;font-weight:bold;letter-spacing:.5px;text-decoration:none">${html(cta)}</a></td></tr></table><p style="margin:13px 0 0;color:#665d6e;font-size:12px;line-height:1.5">Button not opening? Copy this link into your browser:<br><a href="${html(url)}" style="color:#5c2bbd;word-break:break-all">${html(url)}</a></p>`;
  const memberActivationFooter = `<strong style="color:#211a2b">Madhouse Gym, Rotherham · Carlton</strong><br><a href="https://madhousegym.online" style="color:#5c2bbd">madhousegym.online</a>`;
  const renderedHtml = madhouseMemberActivation ? madhouseInvitationEmailShell(memberActivationContent, testMode, memberActivationFooter) : genericHtml;
  const destinationType = input.templateKey === "staff_invitation" ? "Staff access activation page" : input.templateKey === "member_activation" ? "R12 membership account link page" : "R12 account page";
  const madhouseCustomerTemplate = new Set<NotificationTemplateKey>([
    "member_activation", "join_incomplete", "monthly_payment_failed", "existing_member_payment_setup",
    "yearly_renewal_1_month", "yearly_renewal_1_week", "yearly_renewal_final_days",
    "induction_reminder", "order_ready_for_collection", "collection_reminder", "schedule_update", "membership_grace_warning", "membership_access_suspended", "class_booking_confirmation", "coaching_update", "gym_announcement",
  ]).has(input.templateKey) && /madhouse/i.test(organisation);
  if (madhouseCustomerTemplate) sender = "apparel";
  return { sender, senderName: sender === "apparel" ? "Madhouse Gym" : notificationConfig().fromNames[sender], senderAddress: sender === "apparel" ? "contact@madhousegym.online" : senderAddress(sender), replyTo: sender === "apparel" ? { name: "Madhouse Gym", address: "contact@madhousegym.online" } : undefined, subject: `${testPrefix}${subject}`, cta, destination: url, destinationType, text: textContent, html: renderedHtml };
}
