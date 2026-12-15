import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { isMadhouseAcceptanceRecipient, madhouseInvitationDeliveryMode } from "../lib/madhouse-acceptance";
import { renderNotification } from "../lib/notification-templates";

const migration = readFileSync(new URL("../supabase/migrations/2026-12-14-production-madhouse-controlled-acceptance.sql", import.meta.url), "utf8");
const action = readFileSync(new URL("../app/club/members/activation/actions.ts", import.meta.url), "utf8");
const worker = readFileSync(new URL("../app/api/internal/notification-worker/route.ts", import.meta.url), "utf8");

test("acceptance recipient matching is exact, normalized, and rejects aliases not explicitly listed", () => {
  const allowlist = "testing@r12.live,testing2@r12.live";
  assert.equal(isMadhouseAcceptanceRecipient("TESTING@R12.LIVE", allowlist), true);
  assert.equal(isMadhouseAcceptanceRecipient("testing+2@r12.live", allowlist), false);
  assert.equal(isMadhouseAcceptanceRecipient("someone@example.com", allowlist), false);
  assert.equal(isMadhouseAcceptanceRecipient("someone@example.com", "testing@r12.live,testing2@r12.live,someone@example.com"), false);
  assert.equal(isMadhouseAcceptanceRecipient(null, allowlist), false);
});

test("restricted invitation delivery is separate from the unrestricted campaign gate", () => {
  const secret = "a-server-only-invitation-secret-long-enough-for-validation";
  assert.deepEqual(madhouseInvitationDeliveryMode({ R12_MADHOUSE_MEMBER_INVITATION_TOKEN_SECRET: secret }), { enabled: false, acceptanceOnly: false });
  const production = { VERCEL_ENV: "production", NEXT_PUBLIC_SUPABASE_URL: "https://fesbwmpmxeqvkqkhigod.supabase.co", R12_MADHOUSE_MEMBER_INVITATION_TOKEN_SECRET: secret, R12_MADHOUSE_ACCEPTANCE_INVITATIONS_ENABLED: "true", R12_MADHOUSE_ACCEPTANCE_TEST_RECIPIENTS: "testing@r12.live,testing2@r12.live" };
  assert.deepEqual(madhouseInvitationDeliveryMode(production), { enabled: true, acceptanceOnly: true });
  assert.deepEqual(madhouseInvitationDeliveryMode({ ...production, VERCEL_ENV: "preview", NEXT_PUBLIC_SUPABASE_URL: "https://cpfmddinellyohjcyefu.supabase.co" }), { enabled: false, acceptanceOnly: false });
  assert.deepEqual(madhouseInvitationDeliveryMode({ R12_MADHOUSE_MEMBER_INVITATION_TOKEN_SECRET: secret, R12_MADHOUSE_MEMBER_INVITATIONS_ENABLED: "true" }), { enabled: true, acceptanceOnly: false });
});

test("the server action, database write path and delivery worker independently restrict acceptance invitations", () => {
  assert.match(action, /acceptance_test === true/);
  assert.match(action, /isMadhouseAcceptanceRecipient/);
  assert.match(migration, /club_guard_madhouse_acceptance_customer/);
  assert.match(migration, /club_guard_madhouse_acceptance_invitation/);
  assert.match(migration, /club_guard_madhouse_acceptance_access_credential/);
  assert.match(migration, /cannot receive physical access credentials/);
  assert.match(migration, /club_guard_madhouse_acceptance_access_projection/);
  assert.match(migration, /club_ensure_person_access_credentials_acceptance_base/);
  assert.match(migration, /synthetic_acceptance_test/);
  assert.match(migration, /cannot receive entitlements/);
  assert.match(migration, /cannot create collection arrangements or obligations/);
  assert.match(migration, /cannot initiate Stripe billing/);
  assert.match(migration, /club_madhouse_acceptance_recipients/);
  assert.match(migration, /Outstanding Madhouse invitations must be reconciled/);
  assert.match(migration, /expires_at timestamptz/);
  assert.match(migration, /check \(not enabled or expires_at is not null\)/);
  assert.match(migration, /enabled and expires_at>now\(\)/);
  assert.match(migration, /campaign_enabled boolean not null default false/);
  assert.match(migration, /enabled boolean not null default false/);
  assert.match(migration, /c\.acceptance_test/);
  assert.match(worker, /details\.acceptance_test/);
  assert.match(worker, /isMadhouseAcceptanceRecipient\(recipientEmail\)/);
  assert.match(migration, /acceptance_test/);
  assert.match(migration, /'testing@r12\.live'[\s\S]*'testing2@r12\.live'/);
  assert.match(migration, /email not in \('testing@r12\.live','testing2@r12\.live'\)/);
  assert.doesNotMatch(migration, /testing3@r12\.live/);
  assert.match(migration, /c\.user_id=nullif\(x\.item->>'user_id',''\)::uuid/);
  assert.match(migration, /not membership\.acceptance_test and not coalesce\(c\.acceptance_test,false\)/);
  assert.match(migration, /control\.enabled and control\.expires_at>now\(\)/);
  assert.match(migration, /join public\.club_madhouse_acceptance_recipients r[\s\S]*c\.acceptance_test\)/);
  assert.match(migration, /c\.acceptance_test is not true and not coalesce\(v_campaign,false\) and not coalesce\(v_acceptance_only,false\)/);
});

test("acceptance finance exclusion is compatible with the published classification correction", () => {
  // The published e2babb2 correction changes transaction classification and
  // reconciliation only. It does not redefine this shared member-count RPC.
  assert.match(migration, /create or replace function public\.club_finance_member_counts_secure/);
  assert.match(migration, /and not membership\.acceptance_test and not coalesce\(c\.acceptance_test,false\)/);
  assert.doesNotMatch(migration, /club_finance_(?:stripe|gocardless|commerce|provider)_/);
});

test("acceptance preserves the approved Production invitation template exactly", () => {
  const rendered = renderNotification({ templateKey: "madhouse_member_invitation", payload: {
    name: "Acceptance Existing Account", maskedEmail: "t••••@r12.live",
    activationUrl: "https://app.r12.live/member-hub/activate?invitation=12345678-1234-4234-8234-123456789abc#token=abc",
  } });
  assert.equal(rendered.subject, "Activate your Madhouse Gym Member App today!");
  assert.equal(rendered.senderName, "Madhouse Gym");
  assert.equal(rendered.senderAddress, "contact@madhousegym.online");
  assert.match(rendered.text, /MADHOUSE GYM\nROTHERHAM & CARLTON/);
  assert.match(rendered.html, /MADHOUSE GYM/);
});
