import assert from "node:assert/strict";
import test from "node:test";
import { isMadhouseInvitationOrganisationAllowed, madhouseInvitationOrganisationId } from "../lib/madhouse-invitation-tenant";

const preview = { VERCEL_ENV: "preview", NEXT_PUBLIC_SUPABASE_URL: "https://cpfmddinellyohjcyefu.supabase.co" };
const production = { VERCEL_ENV: "production", NEXT_PUBLIC_SUPABASE_URL: "https://fesbwmpmxeqvkqkhigod.supabase.co" };

test("invitation tenant is pinned to the matching server-side Supabase deployment", () => {
  assert.equal(madhouseInvitationOrganisationId(preview), "59a3cef9-13ce-4ce3-b231-8011d3c678d4");
  assert.equal(madhouseInvitationOrganisationId(production), "fa44592a-1593-4ad3-a621-63a4a4bcbceb");
  assert.equal(madhouseInvitationOrganisationId({ ...preview, NEXT_PUBLIC_SUPABASE_URL: production.NEXT_PUBLIC_SUPABASE_URL }), null);
  assert.equal(madhouseInvitationOrganisationId({ ...production, NEXT_PUBLIC_SUPABASE_URL: preview.NEXT_PUBLIC_SUPABASE_URL }), null);
  assert.equal(madhouseInvitationOrganisationId({ NEXT_PUBLIC_SUPABASE_URL: production.NEXT_PUBLIC_SUPABASE_URL }), null);
});

test("client supplied organisation IDs cannot switch or spoof the configured tenant", () => {
  assert.equal(isMadhouseInvitationOrganisationAllowed("59a3cef9-13ce-4ce3-b231-8011d3c678d4", preview), true);
  assert.equal(isMadhouseInvitationOrganisationAllowed("fa44592a-1593-4ad3-a621-63a4a4bcbceb", preview), false);
  assert.equal(isMadhouseInvitationOrganisationAllowed("59a3cef9-13ce-4ce3-b231-8011d3c678d4", production), false);
  assert.equal(isMadhouseInvitationOrganisationAllowed("fa44592a-1593-4ad3-a621-63a4a4bcbceb", production), true);
});
