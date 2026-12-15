import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { isMadhouseAcceptanceRecipient, madhouseInvitationDeliveryMode } from "../lib/madhouse-acceptance";

const accessGuard = readFileSync(new URL("../supabase/migrations/2027-03-30-production-madhouse-acceptance-access-guard.sql", import.meta.url), "utf8");
const fixtures = readFileSync(new URL("../supabase/deployment/2026-12-15-madhouse-controlled-acceptance-fixture.sql", import.meta.url), "utf8");
const openWindow = readFileSync(new URL("../supabase/deployment/2026-12-15-madhouse-controlled-acceptance-open-window.sql", import.meta.url), "utf8");
const closeWindow = readFileSync(new URL("../supabase/deployment/2026-12-15-madhouse-controlled-acceptance-close-window.sql", import.meta.url), "utf8");
const registration = readFileSync(new URL("../supabase/deployment/2027-03-30-production-madhouse-acceptance-access-guard-register.sql", import.meta.url), "utf8");
const action = readFileSync(new URL("../app/club/members/activation/actions.ts", import.meta.url), "utf8");
const worker = readFileSync(new URL("../app/api/internal/notification-worker/route.ts", import.meta.url), "utf8");

test("acceptance recipient matching is exact, normalized, and rejects aliases not explicitly listed", () => {
  const allowlist = "testing@r12.live,testing2@r12.live,testing3@r12.live";
  assert.equal(isMadhouseAcceptanceRecipient("TESTING@R12.LIVE", allowlist), true);
  assert.equal(isMadhouseAcceptanceRecipient("testing+2@r12.live", allowlist), false);
  assert.equal(isMadhouseAcceptanceRecipient("testing3@r12.live", allowlist), false);
  assert.equal(isMadhouseAcceptanceRecipient("someone@example.com", allowlist), false);
  assert.equal(isMadhouseAcceptanceRecipient(null, allowlist), false);
});

test("synthetic members link normally without permanent PIN or QR issuance", () => {
  assert.match(accessGuard, /if not coalesce\(r\.acceptance_test,false\) then perform public\.club_ensure_person_access_credentials/);
  assert.match(accessGuard, /before insert or update of organisation_id,customer_id,credential_type,permanent,status/);
  assert.match(accessGuard, /new\.permanent and new\.credential_type in \('pin','qr'\)/);
  assert.match(accessGuard, /Synthetic acceptance members cannot receive permanent PIN or QR credentials/);
  assert.match(accessGuard, /club_holder_access_projection_refresh/);
  assert.match(accessGuard, /create or replace function public\.club_refresh_grant_access_projection\(\)[\s\S]*if not coalesce\(r\.acceptance_test,false\) then perform public\.club_ensure_person_access_credentials/);
  assert.match(accessGuard, /create or replace function public\.club_get_my_access_pass\(p_organisation_id uuid\)[\s\S]*if c\.acceptance_test then credentials:=jsonb_build_object\('pin',null,'qrToken',null/);
  assert.match(accessGuard, /'accessAllowed',not c\.acceptance_test/);
  assert.match(accessGuard, /acceptance_test_no_physical_access/);
  assert.match(accessGuard, /update of organisation_id,customer_id,credential_type,permanent,status on public\.club_access_credentials/);
  assert.match(accessGuard, /Existing synthetic members already have permanent PIN\/QR credentials/);
});

test("restricted delivery is limited in SQL and application code even if campaign flag is accidentally enabled", () => {
  assert.match(accessGuard, /if coalesce\(controlled,false\) then[\s\S]*two approved synthetic recipients/);
  assert.match(accessGuard, /if coalesce\(v_acceptance_only,false\) then[\s\S]*testing@r12\.live','testing2@r12\.live/);
  assert.match(accessGuard, /set active=\(email in \('testing@r12\.live','testing2@r12\.live'\)\)/);
  assert.match(accessGuard, /not public\.club_capability_allowed\(new\.organisation_id,auth\.uid\(\),'memberships\.assign'\)/);
  assert.match(accessGuard, /new\.status is distinct from old\.status/);
  assert.match(accessGuard, /old\.acceptance_test and not new\.acceptance_test/);
});

test("operator fixture SQL is idempotent, catalogue-checked, non-collecting, and fails if access minting occurs", () => {
  assert.match(fixtures, /acceptance-2026-12-15:/);
  assert.match(fixtures, /p\.billing='recurring'[\s\S]*p\.price_minor=2700/);
  assert.match(fixtures, /f\.amount_minor=2200/);
  assert.match(fixtures, /club_membership_billing_arrangements/);
  assert.match(fixtures, /club_membership_billing_obligations/);
  assert.match(fixtures, /permanent access credential; transaction rolled back/);
  assert.match(fixtures, /testing@r12\.live/);
  assert.match(fixtures, /testing2@r12\.live/);
  assert.match(fixtures, /email='testing3@r12\.live' and active/);
});

test("operator gate SQL never enables campaigns and cannot close before both emails were delivered", () => {
  assert.match(openWindow, /enabled=true,campaign_enabled=false/);
  assert.match(openWindow, /testing3@r12\.live/);
  assert.match(closeWindow, /i\.status in \('sent','redeemed'\)/);
  assert.match(closeWindow, /n\.state in \('pending','queued','sending'\)/);
  assert.match(closeWindow, /enabled=false,campaign_enabled=false/);
  assert.doesNotMatch(closeWindow, /status='revoked'/);
});

test("forward migration registration pins the exact migration checksum", () => {
  const checksum = createHash("sha256").update(accessGuard).digest("hex");
  assert.match(registration, new RegExp(`v_checksum constant text:='${checksum}'`));
  assert.match(registration, /insert into public\.r12_schema_migrations\(migration_name,checksum,source,note\)/);
  assert.match(registration, /v_existing is not null and v_existing<>v_checksum/);
  assert.match(registration, /email='testing@r12\.live' and active/);
  assert.match(registration, /email='testing2@r12\.live' and active/);
});

test("restricted invitation delivery is separate from the unrestricted campaign gate", () => {
  const secret = "a-server-only-invitation-secret-long-enough-for-validation";
  assert.deepEqual(madhouseInvitationDeliveryMode({ R12_MADHOUSE_MEMBER_INVITATION_TOKEN_SECRET: secret }), { enabled: false, acceptanceOnly: false });
  assert.deepEqual(madhouseInvitationDeliveryMode({ R12_MADHOUSE_MEMBER_INVITATION_TOKEN_SECRET: secret, R12_MADHOUSE_ACCEPTANCE_INVITATIONS_ENABLED: "true", R12_MADHOUSE_ACCEPTANCE_TEST_RECIPIENTS: "testing@r12.live" }), { enabled: true, acceptanceOnly: true });
  assert.deepEqual(madhouseInvitationDeliveryMode({ R12_MADHOUSE_MEMBER_INVITATION_TOKEN_SECRET: secret, R12_MADHOUSE_MEMBER_INVITATIONS_ENABLED: "true" }), { enabled: true, acceptanceOnly: false });
});

test("the server action, database write path and delivery worker independently restrict acceptance invitations", () => {
  assert.match(action, /acceptance_test === true/);
  assert.match(action, /isMadhouseAcceptanceRecipient/);
  assert.match(accessGuard, /club_guard_madhouse_acceptance_invitation/);
  assert.match(accessGuard, /club_madhouse_acceptance_recipients/);
  assert.match(accessGuard, /campaign_enabled/);
  assert.match(accessGuard, /enabled/);
  assert.match(worker, /details\.acceptance_test/);
  assert.match(worker, /isMadhouseAcceptanceRecipient\(recipientEmail\)/);
  assert.match(accessGuard, /acceptance_test/);
});
