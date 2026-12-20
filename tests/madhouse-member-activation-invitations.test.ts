import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { deriveMemberInvitationToken, hashMemberInvitationToken, verifyMemberInvitationToken } from "../lib/madhouse-member-invitation-token";
import { renderClubStaffEmailPreview } from "../lib/club-staff-email-preview";
import { renderNotification } from "../lib/notification-templates";

const migration = readFileSync(new URL("../supabase/migrations/2027-02-12-madhouse-member-self-service-activation-invitations.sql", import.meta.url), "utf8");
const actions = readFileSync(new URL("../app/club/members/activation/actions.ts", import.meta.url), "utf8");
const worker = readFileSync(new URL("../app/api/internal/notification-worker/route.ts", import.meta.url), "utf8");
const claim = readFileSync(new URL("../supabase/migrations/2026-11-19-club-auto-link-verified-imported-members.sql", import.meta.url), "utf8");
const access = readFileSync(new URL("../supabase/migrations/2026-12-04-member-pin-qr-access-pass.sql", import.meta.url), "utf8");

const invitationId = "d7d19286-9eec-4bb5-b7bf-1df5df2ebc09";
const secret = "a-long-random-server-only-secret-with-more-than-thirty-two-bytes";

test("valid verified-email activation calls the existing exact-customer claim atomically", () => {
  const redeem = migration.slice(migration.indexOf("create or replace function public.club_redeem_madhouse_member_activation_invitation"), migration.indexOf("-- Keep the old worker signature"));
  assert.match(redeem, /email_confirmed_at/);
  assert.match(redeem, /i\.invited_email is distinct from v_email/);
  assert.match(redeem, /i\.token_hash is distinct from lower\(p_token_hash\)/);
  assert.match(redeem, /perform public\.club_claim_existing_member\(i\.organisation_id,c\.id\)/);
  assert.match(redeem, /status='redeemed',redeemed_by=auth\.uid\(\),redeemed_at=now\(\)/);
  assert.match(claim, /update public\.club_membership_holders set user_id=auth\.uid\(\),customer_id=null/);
  assert.match(claim, /insert into public\.club_entitlement_grants/);
  assert.match(access, /create trigger club_holder_access_projection_refresh after insert or update or delete on public\.club_membership_holders[\s\S]*club_ensure_person_access_credentials/);
  assert.doesNotMatch(redeem, /insert into public\.club_memberships|insert into public\.club_customers|mandate|subscription/i);
});

test("wrong email, token replay, expiry and already-linked conflicts fail safely", () => {
  const redeem = migration.slice(migration.indexOf("create or replace function public.club_redeem_madhouse_member_activation_invitation"), migration.indexOf("-- Keep the old worker signature"));
  assert.match(redeem, /i\.status not in \('queued','sent'\) or i\.expires_at<=now\(\)/);
  assert.match(redeem, /i\.status='redeemed' and i\.redeemed_by=auth\.uid\(\).*already_linked/s);
  assert.match(redeem, /i\.status not in \('queued','sent'\)/);
  assert.match(redeem, /elsif c\.user_id is not null then[\s\S]*status='exception'/);
  assert.match(redeem, /if c\.user_id=auth\.uid\(\) then[\s\S]*status='redeemed'/);
  assert.match(redeem, /when unique_violation or insufficient_privilege/);
  assert.match(migration, /unique index if not exists club_madhouse_member_activation_one_open_invite/);
  assert.match(migration, /case when invite_status='redeemed' then 'completed'[\s\S]*when user_id is not null then 'already_linked'/);
});

test("shared household emails and ambiguous identities stay in staff review", () => {
  const classifier = migration.slice(migration.indexOf("create or replace function public.club_madhouse_member_activation_candidate_state"), migration.indexOf("create or replace function public.club_preview_madhouse_member_activation_invitations"));
  assert.match(classifier, /club_imported_member_email_is_ambiguous/);
  assert.match(classifier, /count\(\*\).*club_customers/s);
  assert.match(classifier, /shared_or_ambiguous_email/);
  assert.match(classifier, /account_link_conflict/);
  assert.match(migration, /'shared_or_placeholder'/);
  assert.match(migration, /'exception'/);
});

test("only active Madhouse gym holders can be included; expired or historical memberships cannot", () => {
  const classifier = migration.slice(migration.indexOf("create or replace function public.club_madhouse_member_activation_candidate_state"), migration.indexOf("create or replace function public.club_preview_madhouse_member_activation_invitations"));
  assert.match(classifier, /organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'/);
  assert.match(classifier, /m\.status='active' and m\.starts_at<=now\(\) and \(m\.ends_at is null or m\.ends_at>now\(\)\)/);
  assert.match(classifier, /pe\.entitlement_key='gym_access'/);
  assert.match(classifier, /h\.customer_id=c\.id/);
  assert.match(classifier, /not_active/);
});

test("preview and queue/redeem RPCs enforce management or authenticated user access with tenant isolation", () => {
  for (const functionName of ["club_preview_madhouse_member_activation_invitations", "club_queue_madhouse_member_activation_invitations"]) {
    const start = migration.indexOf(`create or replace function public.${functionName}`);
    const end = migration.indexOf("$$;", start);
    const body = migration.slice(start, end);
    assert.match(body, /p_organisation_id<>'fa44592a-1593-4ad3-a621-63a4a4bcbceb'/);
    assert.match(body, /role in \('owner','gym_admin'\)/);
    assert.match(body, /club_capability_allowed\(p_organisation_id,auth\.uid\(\),'members\.link_account'\)/);
  }
  assert.match(migration, /grant execute on function public\.club_redeem_madhouse_member_activation_invitation\(uuid,text\) to authenticated/);
  assert.match(migration, /grant execute on function public\.club_get_madhouse_member_activation_delivery_context\(uuid\) to service_role/);
  assert.match(migration, /if auth\.role\(\)<>'service_role' then raise exception 'Service access required'/);
  assert.match(migration, /revoke all on public\.club_madhouse_member_activation_invitations from public,anon,authenticated/);
});

test("hash-only tokens are single-invitation bound; outbox has explicit delivery gates and bounded retry batches", () => {
  const token = deriveMemberInvitationToken(invitationId, secret);
  const hash = hashMemberInvitationToken(token);
  assert.equal(verifyMemberInvitationToken(invitationId, secret, hash), true);
  assert.equal(verifyMemberInvitationToken(invitationId, secret, token), false);
  assert.match(migration, /token_hash text not null check \(token_hash ~ '\^\[0-9a-f\]\{64\}\$'\)/);
  assert.match(migration, /values\(v_id,p_organisation_id,v_customer\.id,v_email,v_hash,'queued',now\(\)\+interval '7 days',auth\.uid\(\)\)/);
  assert.match(migration, /v_recent\+jsonb_array_length\(p_entries\)>250/);
  assert.match(migration, /and template_key<>'madhouse_member_invitation'/);
  assert.match(migration, /p_include_madhouse_member_invitations boolean/);
  assert.match(migration, /select id,id customer_id,display_name/);
  assert.match(migration, /jsonb_build_object\('invitationId',v_id,'name',v_name,'organisationName',v_org_name\)/);
  assert.doesNotMatch(migration, /jsonb_build_object\([^;]*(?:tokenHash|rawToken|activationUrl)/);
  assert.match(migration, /create trigger club_sync_madhouse_member_invitation_delivery_state[\s\S]*after update of state/);
  assert.match(migration, /set status='expired',updated_at=now\(\) where id=i\.id/);
  assert.match(migration, /set status='exception',failure_code='identity_changed'/);
  assert.match(worker, /madhouseInvitationDeliveryMode\(\)/);
  assert.match(worker, /p_include_madhouse_member_invitations: includeMadhouseInvitations/);
  assert.match(worker, /club_get_madhouse_member_activation_delivery_context/);
  const previewPage = readFileSync("app/club/staff/email-preview/page.tsx", "utf8");
  const emailActions = readFileSync("app/club/staff/email-actions.ts", "utf8");
  assert.match(previewPage, /renderClubStaffEmailPreview\(key, context\.organisation\.name\)/);
  assert.match(emailActions, /renderClubStaffEmailPreview\(input\.sample\)/);
  assert.match(emailActions, /subject: rendered\.subject, text: rendered\.text, html: rendered\.html/);
  assert.match(previewPage, /subject: rendered\.subject/);
  assert.match(previewPage, /html: rendered\.html/);
  assert.match(worker, /renderNotification\(\{ templateKey: row\.template_key/);
  assert.match(readFileSync("components/club-email-preview.tsx", "utf8"), /useState<Sample>\("madhouse_member_invitation"\)/);
  assert.match(previewPage, /madhouse_member_invitation/);
  assert.match(worker, /madhouse_member_invitation/);
  assert.match(readFileSync("lib/club-staff-email-preview.ts", "utf8"), /madhouse_member_invitation: \{ templateKey: "madhouse_member_invitation"/);
});

test("management sending requires explicit confirmation and worker configuration; member flow keeps Glow verification separate", () => {
  assert.match(actions, /\["owner", "gym_admin"\]/);
  assert.match(actions, /madhouseInvitationDeliveryMode\(\)\.enabled/);
  assert.match(actions, /madhouseCustomerEmailAvailable\(\)/);
  assert.match(worker, /madhouseCustomerEmailAvailable\(\)/);
  assert.match(actions, /nudgeNotificationWorker\(\)/);
  assert.match(readFileSync("app/club/staff/email-preview/page.tsx", "utf8"), /madhouse_member_invitation/);
  assert.match(readFileSync("components/club-email-preview.tsx", "utf8"), /Madhouse — existing member invitation/);
  assert.match(readFileSync("app/club/staff/email-actions.ts", "utf8"), /renderClubStaffEmailPreview\(input\.sample\)/);
  const env = process.env as Record<string, string | undefined>;
  const previousFrom = env.MADHOUSE_APPAREL_EMAIL_FROM;
  const environmentKeys = ["NODE_ENV", "VERCEL_ENV", "R12_APP_BASE_URL"] as const;
  const previousEnvironment = Object.fromEntries(environmentKeys.map(key => [key, env[key]]));
  env.NODE_ENV = "production";
  env.VERCEL_ENV = "production";
  env.R12_APP_BASE_URL = "https://app.r12.live";
  env.MADHOUSE_APPAREL_EMAIL_FROM = "contact@madhousegym.online";
  const rendered = renderClubStaffEmailPreview("madhouse_member_invitation");
  assert.equal(rendered.cta, "ACTIVATE MY FREE R12 ACCOUNT");
  assert.equal(rendered.sender, "apparel");
  assert.equal(rendered.senderAddress, "contact@madhousegym.online");
  assert.equal(rendered.senderName, "Madhouse Gym");
  assert.deepEqual(rendered.replyTo, { name: "Madhouse Gym", address: "contact@madhousegym.online" });
  assert.match(rendered.text, /Hi Alex Member/);
  assert.match(rendered.html, /Hi Alex Member/);
  assert.match(rendered.text, /Your gym just got an upgrade\./);
  assert.match(rendered.text, /Welcome to your new member app/);
  assert.match(rendered.text, /WHAT CAN YOU DO WITH R12\?/);
  assert.match(rendered.text, /Your invitation is valid for seven days\./);
  assert.match(rendered.html, /Your invitation is valid for seven days\./);
  assert.match(rendered.html, /max-width:600px/);
  assert.match(rendered.html, /madhouse-club-wide\.png/);
  assert.doesNotMatch(rendered.html, /brand\/r12-club-emblem\.png|>\s*\+\s*</);
  assert.equal(rendered.subject, "[TEST] Activate your Madhouse Gym Member App today!");
  assert.match(rendered.html, /<h1[^>]*>MADHOUSE GYM<\/h1><div[^>]*>ROTHERHAM &amp; CARLTON<\/div><img src="[^"]*madhouse-club-wide\.png" width="164" alt="Combined R12 and Madhouse Gym branding"/);
  assert.match(rendered.html, /font-family:'Arial Black',Arial,Helvetica,sans-serif/);
  assert.doesNotMatch(rendered.html, /Madhouse joins R12|MADHOUSE JOINS R12|R12 × MADHOUSE|MADHOUSE · ROTHERHAM · CARLTON/);
  assert.match(rendered.text, /MADHOUSE GYM\nROTHERHAM & CARLTON\n\nHi Alex Member/);
  assert.match(rendered.html, /Your gym just got an upgrade\.[\s\S]*Welcome to your new member app/);
  assert.match(rendered.text, /Your current membership and payment arrangements remain unchanged\./);
  assert.match(rendered.text, /There is no additional charge to activate your R12 account/);
  assert.match(rendered.text, /Book your classes/);
  assert.match(rendered.text, /track your fitness progress/);
  assert.doesNotMatch(rendered.text, /Your membership stays yours|Your club\. Your progress\.|R12 × MADHOUSE/);
  assert.doesNotMatch(rendered.html, /Your membership stays yours|Your club\. Your progress\.|R12 × MADHOUSE/);
  assert.match(rendered.text, /https:\/\/app\.r12\.live\/member-hub\/activate\?invitation=/);
  assert.match(rendered.html, /href="https:\/\/app\.r12\.live\/member-hub\/activate\?invitation=/);
  assert.match(rendered.text, /https:\/\/apps\.apple\.com\/gb\/app\/r12\/id6826376621/);
  assert.match(rendered.text, /https:\/\/play\.google\.com\/store\/apps\/details\?id=live\.r12\.training/);
  assert.match(rendered.html, /href="https:\/\/apps\.apple\.com\/gb\/app\/r12\/id6826376621"/);
  assert.match(rendered.html, /href="https:\/\/play\.google\.com\/store\/apps\/details\?id=live\.r12\.training"/);
  assert.match(rendered.html, /tools\.applemediaservices\.com\/api\/badges\/download-on-the-app-store/);
  assert.match(rendered.html, /play\.google\.com\/intl\/en_us\/badges\/static\/images\/badges/);
  const approvedDoorCopy = "You'll notice a Gym Access section within your new app. Once our members have had time to get set up, we'll be switching on our new digital door access system, making it even easier to access the gym. We'll let you know when it's ready to use at your gym. Until then, continue accessing the gym as normal.";
  assert.ok(rendered.text.includes(approvedDoorCopy));
  assert.ok(rendered.html.replace(/&#39;/g, "'").includes(approvedDoorCopy));
  assert.equal((rendered.text.match(/MADHOUSE GYM/g) ?? []).length, 1);
  assert.equal((rendered.html.match(/MADHOUSE GYM/g) ?? []).length, 1);
  assert.equal((rendered.text.match(/Welcome to your new member app/g) ?? []).length, 1);
  assert.equal((rendered.html.match(/Welcome to your new member app/g) ?? []).length, 1);
  assert.match(rendered.text, /contact@madhousegym\.online/);
  assert.match(rendered.text, /Madhouse Gym, Rotherham · Carlton/);
  assert.match(rendered.html, /madhousegym\.online/);
  assert.doesNotMatch(rendered.text, /Glow Zone identity verification/);
  const selectedGenericActivation = renderClubStaffEmailPreview("member_activation");
  assert.equal(selectedGenericActivation.subject, "[TEST] Activate your Madhouse Gym Member App today!");
  assert.match(selectedGenericActivation.html, /<h1[^>]*>MADHOUSE GYM<\/h1><div[^>]*>ROTHERHAM &amp; CARLTON<\/div><img src="[^"]*madhouse-club-wide\.png" width="164"/);
  assert.doesNotMatch(selectedGenericActivation.html, /R12 × MADHOUSE|MADHOUSE · ROTHERHAM · CARLTON/);
  const genuineInvitation = renderNotification({ templateKey: "madhouse_member_invitation", payload: {
    name: "Alex Member", maskedEmail: "a••••@example.test", activationUrl: `https://app.r12.live/member-hub/activate?invitation=${invitationId}&token=${deriveMemberInvitationToken(invitationId, secret)}`,
  } });
  const activationUrl = `https://app.r12.live/member-hub/activate?invitation=${invitationId}&token=${deriveMemberInvitationToken(invitationId, secret)}`;
  assert.equal(genuineInvitation.subject, "Activate your Madhouse Gym Member App today!");
  assert.ok(genuineInvitation.text.includes(activationUrl), "the SMTP text body must preserve the complete activation query");
  assert.ok(genuineInvitation.html.includes(`href="${activationUrl.replaceAll("&", "&amp;")}"`), "the delivered CTA must preserve the complete activation query");
  assert.match(genuineInvitation.html, /<h1[^>]*>MADHOUSE GYM<\/h1><div[^>]*>ROTHERHAM &amp; CARLTON<\/div><img src="[^"]*madhouse-club-wide\.png" width="164"/);
  assert.doesNotMatch(genuineInvitation.html, /\[TEST\]|R12 × MADHOUSE|MADHOUSE · ROTHERHAM · CARLTON/);
  const claim = readFileSync(new URL("../components/member-activation-claim.tsx", import.meta.url), "utf8");
  assert.match(claim, /captureMemberInvitationToken/);
  assert.match(claim, /sessionStorage is unavailable|Keep the captured bearer in memory/);
  assert.match(claim, /verifiedSignInHref/);
  assert.match(claim, /verifiedSignUpHref/);
  assert.match(claim, /member-hub\/link/);
  assert.match(claim, /invitation ID alone does not identify you/);
  assert.match(claim, /member-hub\?membershipLinked=1/);
  if (previousFrom === undefined) delete env.MADHOUSE_APPAREL_EMAIL_FROM;
  else env.MADHOUSE_APPAREL_EMAIL_FROM = previousFrom;
  for (const key of environmentKeys) {
    const value = previousEnvironment[key];
    if (value === undefined) delete env[key];
    else env[key] = value;
  }
});
