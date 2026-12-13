import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const actions = readFileSync("app/club/members/activation/actions.ts", "utf8");
const component = readFileSync("components/member-activation-claim.tsx", "utf8");
const limiterMigration = readFileSync("supabase/migrations/2027-03-28-madhouse-join-otp-rate-limit.sql", "utf8");

test("activation OTP request revalidates the single-use Madhouse invitation before rate limiting and sending", () => {
  const start = actions.indexOf("export async function requestMadhouseMemberActivationOtpAction");
  const end = actions.indexOf("export async function verifyMadhouseMemberActivationOtpAction", start);
  const request = actions.slice(start, end);
  assert.match(request, /currentInvitation\(input\.invitationId, input\.token\)/);
  assert.match(actions, /madhouseInvitationOrganisationId\(\)/);
  assert.match(actions, /\.eq\("organisation_id", tenantOrganisationId\)/);
  assert.match(actions, /\["queued", "sent"\]\.includes\(data\.status\)/);
  assert.match(actions, /Date\.parse\(data\.expires_at\) <= Date\.now\(\)/);
  assert.match(actions, /verifyMemberInvitationToken\(invitationId, secret, data\.token_hash\)/);
  const limiter = request.indexOf('admin.rpc("club_consume_madhouse_join_otp_rate_limit"');
  const generate = request.indexOf("admin.auth.admin.generateLink");
  const send = request.indexOf("deliverNotification(");
  assert.ok(limiter >= 0 && generate > limiter && send > generate);
  assert.match(request, /createHmac\("sha256", throttleSecret\)/);
  assert.match(request, /madhouseCustomerEmailAvailable\(\)/);
  assert.match(request, /sender: "apparel"/);
  assert.match(request, /senderName: "Madhouse Gym"/);
  assert.match(request, /senderAddress: "contact@madhousegym\.online"/);
  assert.match(request, /replyTo: \{ address: "contact@madhousegym\.online", name: "Madhouse Gym" \}/);
  assert.match(request, /if \(!allowed\)[\s\S]*Too many verification code requests/);
  assert.match(limiterMigration, /email_count>=3 or ip_count>=10/);
  assert.match(limiterMigration, /interval '1 hour'\)\s*>=10/);
});

test("existing and new accounts receive six-digit email OTPs without exposing OTP values", () => {
  const start = actions.indexOf("export async function requestMadhouseMemberActivationOtpAction");
  const end = actions.indexOf("export async function verifyMadhouseMemberActivationOtpAction", start);
  const request = actions.slice(start, end);
  assert.match(request, /type: "magiclink", email: invitation\.email/);
  assert.match(request, /type: "signup", email: invitation\.email, password: input\.password/);
  assert.match(request, /<h1>Connect your existing membership/);
  assert.match(request, /No payment or new membership is involved/);
  assert.match(request, /if \(generated\.error \|\| !otp \|\| !\/\^\\d\{6\}\$\/\.test\(otp\)\)/);
  assert.match(request, /return \{ ok: true as const \}/);
  assert.doesNotMatch(request, /return \{[^}]*\botp\b/);
  assert.doesNotMatch(request, /console\.(?:log|info|warn|error)\([^\n]*otp/i);
  assert.match(actions, /current\.user && current\.user\.email\?\.trim\(\)\.toLowerCase\(\) !== invitation\.email/);
});

test("OTP verification rechecks the invitation, confirms the exact email, and invokes only canonical redemption", () => {
  const start = actions.indexOf("export async function verifyMadhouseMemberActivationOtpAction");
  const verify = actions.slice(start);
  assert.match(verify, /if \(!OTP\.test\(input\.code\)\)/);
  assert.match(verify, /currentInvitation\(input\.invitationId, input\.token\)/);
  assert.match(verify, /auth\.verifyOtp\(\{ email: invitation\.email, token: input\.code, type: input\.accountType === "existing" \? "magiclink" : "signup" \}\)/);
  assert.match(verify, /verified\.data\.user\.email\?\.trim\(\)\.toLowerCase\(\) !== invitation\.email/);
  assert.match(verify, /club_redeem_madhouse_member_activation_invitation/);
  assert.doesNotMatch(verify, /club_memberships|club_billing_arrangements|stripe|terms_accepted|payment_intent/i);
  assert.match(component, /pattern="\[0-9\]\{6\}"/);
  assert.match(component, /autoComplete="one-time-code"/);
  assert.doesNotMatch(component, /useEffect\(\(\) => \{[\s\S]*redeemMadhouseMemberInvitationAction/);
  assert.match(component, /verifyMadhouseMemberActivationOtpAction\(/);
  assert.match(component, /sessionStorage\.removeItem/);
  assert.match(component, /does not create another membership, require payment, change your billing arrangements or ask you to accept new terms/);
});
