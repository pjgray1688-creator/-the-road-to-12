import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const action = readFileSync("app/club/staff/email-actions.ts", "utf8");
const smtp = readFileSync("lib/smtp-transport.ts", "utf8");

test("fixed-recipient Madhouse SMTP verification uses the environment tenant and leaves the live sender gate closed", () => {
  const start = action.indexOf("export async function sendMadhouseApparelEmailVerificationTest");
  const verification = action.slice(start);
  assert.match(verification, /madhouseServerOrganisationId\(\)/);
  assert.match(verification, /input\.organisationId !== tenantOrganisationId/);
  assert.match(verification, /resolveMadhouseSystemAdministratorContext/);
  assert.doesNotMatch(verification, /hasCapability\([^)]*staff\.permissions_manage/);
  assert.match(verification, /sendMadhouseApparelVerificationEmail\(\)/);
  assert.match(verification, /sender verification gate remains disabled/);
  assert.doesNotMatch(verification, /fa44592a-1593-4ad3-a621-63a4a4bcbceb/);
  assert.match(smtp, /contact@madhousegym\.online/);
  assert.match(smtp, /allowUnverifiedTest/);
});
