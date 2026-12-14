import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";

const releaseManifest = readFileSync("supabase/deployment/2026-12-14-madhouse-final-production-migration-sequence.md", "utf8");
const preflight = readFileSync("supabase/deployment/2026-12-14-madhouse-final-production-preflight.sql", "utf8");
const postflight = readFileSync("supabase/deployment/2026-12-14-madhouse-final-production-postflight.sql", "utf8");
const registration = readFileSync("supabase/deployment/2026-12-14-madhouse-final-production-ledger-registration.sql", "utf8");

const migrations = [
  "2026-12-14-madhouse-finance-classification-acceptance.sql",
  "2026-12-15-madhouse-finance-actual-transaction-dates.sql",
  "2026-12-14-madhouse-system-administrator-database-guard.sql",
  "2026-12-15-madhouse-price-match-workflow.sql",
  "2026-12-16-madhouse-active-sports-cycle-exceptions.sql",
  "2026-12-14-madhouse-pass-confirmation-venues.sql",
  "2026-12-14-madhouse-health-screening-documents.sql",
  "2026-12-15-madhouse-balance-card-split.sql",
  "2026-12-16-madhouse-repeat-passes-and-card-balance.sql",
  "2026-12-14-production-madhouse-controlled-acceptance.sql",
];

test("one authoritative ordered migration package hashes and registers each complete source", () => {
  const manifestOrder = migrations.map(name => releaseManifest.indexOf(name));
  assert.ok(manifestOrder.every(index => index >= 0));
  assert.deepEqual([...manifestOrder].sort((a, b) => a - b), manifestOrder);
  for (const name of migrations) {
    const path = `supabase/migrations/${name}`;
    const sql = readFileSync(path, "utf8");
    const checksum = createHash("sha256").update(sql).digest("hex");
    assert.match(releaseManifest, new RegExp(`${name.replaceAll(".", "\\.")}.*${checksum}`));
    assert.ok(preflight.includes(`'${path}','${checksum}'`), `${name} preflight checksum`);
    assert.ok(registration.includes(`'${path}','${checksum}'`), `${name} registration checksum`);
  }
  assert.match(preflight, /NOT_REGISTERED/);
  assert.match(preflight, /CHECKSUM_CONFLICT/);
  assert.match(postflight, /acceptance gate remains closed/);
  assert.match(registration, /Controlled member acceptance gate must remain disabled/);
  assert.match(registration, /Final migration ledger registration failed/);
});

test("final new-member joining retains the approved OTP/password requirements and health screening", () => {
  const page = readFileSync("components/madhouse-public-join.tsx", "utf8");
  const route = readFileSync("app/join/[clubSlug]/page.tsx", "utf8");
  assert.match(page, /validateAuthPassword/);
  assert.match(page, /AUTH_PASSWORD_MIN_LENGTH/);
  assert.match(page, /api\/public\/madhouse\/join\/otp/);
  assert.match(page, /verifyOtp/);
  assert.match(page, /onPaste=/);
  assert.match(page, /screeningAnswers: answers/);
  assert.match(page, /explicitHealthDataConsent/);
  assert.match(route, /screening=\{screening\}/);
});
