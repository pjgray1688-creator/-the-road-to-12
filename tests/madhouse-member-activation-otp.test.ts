import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { deriveMemberInvitationToken, hashMemberInvitationToken, verifyMemberInvitationToken, verifyPresentedMemberInvitationToken } from "../lib/madhouse-member-invitation-token";
import { safeInternalReturnTo } from "../lib/auth-return";

const actions = readFileSync("app/club/members/activation/actions.ts", "utf8");
const component = readFileSync("components/member-activation-claim.tsx", "utf8");
const page = readFileSync("app/member-hub/activate/page.tsx", "utf8");
const callback = readFileSync("components/auth-callback-client.tsx", "utf8");
const verifyPage = readFileSync("components/verify-account-client.tsx", "utf8");
const accountPage = readFileSync("app/account/page.tsx", "utf8");
const memberHub = readFileSync("app/member-hub/page.tsx", "utf8");
const activationCss = readFileSync("components/member-activation-claim.module.css", "utf8");
const migration = readFileSync("supabase/migrations/2026-12-20-madhouse-auto-link-verified-membership.sql", "utf8");
const appleMigration = readFileSync("supabase/migrations/2026-12-21-madhouse-apple-invitation-claims.sql", "utf8");

test("an issued invitation is validated by its stored token hash even after the signing secret rotates", () => {
  const invitationId = "d7d19286-9eec-4bb5-b7bf-1df5df2ebc09";
  const originalToken = deriveMemberInvitationToken(invitationId, "original-issued-secret-with-enough-bytes-to-be-safe");
  const storedHash = hashMemberInvitationToken(originalToken);
  assert.equal(verifyMemberInvitationToken(invitationId, "original-issued-secret-with-enough-bytes-to-be-safe", storedHash), true);
  assert.equal(verifyMemberInvitationToken(invitationId, "rotated-secret-with-enough-bytes-to-be-safe-now", storedHash), false);
  assert.equal(verifyPresentedMemberInvitationToken(originalToken, storedHash), true);
  assert.equal(verifyPresentedMemberInvitationToken("0".repeat(64), storedHash), false);
  assert.match(actions, /verifyPresentedMemberInvitationToken\(token, data\.token_hash\)/);
  assert.doesNotMatch(actions.slice(actions.indexOf("async function currentInvitation"), actions.indexOf("export async function validateMadhouseMemberInvitationAction")), /R12_MADHOUSE_MEMBER_INVITATION_TOKEN_SECRET|verifyMemberInvitationToken/);
});

test("invitation validation retains tenant, status, expiry and canonical redemption checks while ignoring general delivery gates", () => {
  const validation = actions.slice(actions.indexOf("async function currentInvitation"), actions.indexOf("async function authorised"));
  assert.match(validation, /madhouseServerOrganisationId\(\)/);
  assert.match(validation, /\.eq\("organisation_id", tenantOrganisationId\)/);
  assert.match(validation, /\["queued", "sent"\]\.includes\(data\.status\)/);
  assert.match(validation, /Date\.parse\(data\.expires_at\) <= Date\.now\(\)/);
  assert.match(actions, /club_redeem_madhouse_member_activation_invitation/);
  assert.doesNotMatch(validation, /R12_MADHOUSE_MEMBER_INVITATIONS_ENABLED|R12_MEMBER_ACTIVATION_EMAILS_ENABLED|campaign_enabled/);
});

test("activation gives clear sign-in and new-account routes and preserves the invitation through shared auth", () => {
  assert.match(component, /Already have an R12 account\?/);
  assert.match(component, /New to R12\?/);
  assert.match(component, /mode=signIn/);
  assert.match(component, /mode=signUp/);
  assert.match(component, /next=\$\{encodeURIComponent\(returnTo\)\}/);
  assert.doesNotMatch(component, /type="radio"|Email me a six-digit code|OTP|verification code/i);
  const returnTo = "/member-hub/activate?invitation=d7d19286-9eec-4bb5-b7bf-1df5df2ebc09#token=" + "a".repeat(64);
  assert.equal(safeInternalReturnTo(returnTo), returnTo);
  assert.match(page, /title="Activate your Madhouse membership"/);
  assert.match(callback, /autoLinkVerifiedMadhouseMember/);
  assert.match(verifyPage, /verifyOtp\([\s\S]*autoLinkVerifiedMadhouseMember/);
  assert.match(accountPage, /signInWithPassword\([\s\S]*autoLinkVerifiedMadhouseMember/);
  assert.match(memberHub, /autoLinkVerifiedMadhouseMember[\s\S]*club_list_my_memberships/);
  assert.match(migration, /if not c\.acceptance_test then/);
  assert.match(migration, /club_ensure_person_access_credentials/);
  assert.match(activationCss, /@media\s*\(max-width:\s*600px\)/);
  assert.match(component, /window\.history\.replaceState/);
});

test("automatic and invitation linking share the canonical claimant and preserve identity safeguards", () => {
  assert.match(migration, /email_confirmed_at is not null/);
  assert.match(migration, /count\(\*\).*lower\(btrim\(c\.email\)\)=v_email/s);
  assert.match(migration, /if v_count<>1 then return jsonb_build_object\('state','ambiguous'\)/);
  assert.match(migration, /club_imported_member_email_is_ambiguous/);
  assert.match(migration, /club_claim_existing_member\(v_org\.id,v_customer\.id\)/);
  assert.match(migration, /club_auto_link_verified_imported_member\(\);/);
  assert.match(migration, /club_list_my_memberships\(\)[\s\S]*club_auto_link_verified_imported_member\(\)/);
  assert.match(actions, /club_redeem_madhouse_member_activation_invitation/);
  assert.doesNotMatch(actions, /user\.email\?\.trim\(\)\.toLowerCase\(\) !== invitation\.email/);
});

test("Apple private relay invitation claims require a valid token, exact invited name, verified session and no account or household conflict", () => {
  assert.match(appleMigration, /i\.token_hash is distinct from lower\(p_token_hash\)/);
  assert.match(appleMigration, /email_confirmed_at/);
  assert.match(appleMigration, /v_name is null/);
  assert.match(appleMigration, /club_madhouse_invitation_claim_proofs/);
  assert.doesNotMatch(appleMigration, /h record;\s*e record/i);
  assert.match(appleMigration, /position\('e record' in pg_get_functiondef/);
  assert.match(appleMigration, /club_product_entitlements entitlement/);
  assert.match(appleMigration, /Shared or ambiguous legacy identity requires staff verification/);
  assert.match(appleMigration, /Account is already linked to another member/);
  assert.match(appleMigration, /member\.activation_invitation_redeemed/);
  assert.doesNotMatch(appleMigration, /set email\s*=|set display_name\s*=/i);
});

test("linking does not create another membership, payment arrangement, charge or physical credential", () => {
  assert.doesNotMatch(migration, /insert into public\.club_memberships|insert into public\.club_membership_billing_arrangements|club_access_credentials|stripe|gocardless/i);
  assert.doesNotMatch(actions.slice(actions.indexOf("export async function redeemMadhouseMemberInvitationAction")), /insert into public\.club_memberships|billing_arrangements|stripe|gocardless/i);
  assert.match(component, /window\.location\.replace\("\/member-hub\?membershipLinked=1"\)/);
  assert.doesNotMatch(component, /Your existing membership and its payment arrangements have been retained|Open R12 Member/);
});
