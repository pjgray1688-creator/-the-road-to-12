import assert from "node:assert/strict";
import test from "node:test";
import { isMadhouseOrganisationAllowed, madhouseServerOrganisationId } from "../lib/madhouse-server-tenant";

const preview = { VERCEL_ENV: "preview", NEXT_PUBLIC_SUPABASE_URL: "https://cpfmddinellyohjcyefu.supabase.co" };
const production = { VERCEL_ENV: "production", NEXT_PUBLIC_SUPABASE_URL: "https://fesbwmpmxeqvkqkhigod.supabase.co" };

test("Madhouse tenant is pinned to the matching server-side Supabase deployment", () => {
  assert.equal(madhouseServerOrganisationId(preview), "59a3cef9-13ce-4ce3-b231-8011d3c678d4");
  assert.equal(madhouseServerOrganisationId(production), "fa44592a-1593-4ad3-a621-63a4a4bcbceb");
  assert.equal(madhouseServerOrganisationId({ ...preview, NEXT_PUBLIC_SUPABASE_URL: production.NEXT_PUBLIC_SUPABASE_URL }), null);
  assert.equal(madhouseServerOrganisationId({ ...production, NEXT_PUBLIC_SUPABASE_URL: preview.NEXT_PUBLIC_SUPABASE_URL }), null);
  assert.equal(madhouseServerOrganisationId({ NEXT_PUBLIC_SUPABASE_URL: production.NEXT_PUBLIC_SUPABASE_URL }), null);
});

test("client supplied organisation IDs cannot switch or spoof the configured Madhouse tenant", () => {
  assert.equal(isMadhouseOrganisationAllowed("59a3cef9-13ce-4ce3-b231-8011d3c678d4", preview), true);
  assert.equal(isMadhouseOrganisationAllowed("fa44592a-1593-4ad3-a621-63a4a4bcbceb", preview), false);
  assert.equal(isMadhouseOrganisationAllowed("59a3cef9-13ce-4ce3-b231-8011d3c678d4", production), false);
  assert.equal(isMadhouseOrganisationAllowed("fa44592a-1593-4ad3-a621-63a4a4bcbceb", production), true);
});
