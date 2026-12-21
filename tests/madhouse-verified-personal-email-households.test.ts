import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

const migration = readFileSync("supabase/migrations/2027-03-31-madhouse-verified-personal-email-foundation-and-households.sql", "utf8");
const action = readFileSync("app/club/members/actions.ts", "utf8");
const invitations = readFileSync("supabase/migrations/2027-02-12-madhouse-member-self-service-activation-invitations.sql", "utf8");
const claims = readFileSync("supabase/migrations/2026-12-21-madhouse-apple-invitation-claims.sql", "utf8");
const registration = readFileSync("supabase/deployment/2027-03-31-madhouse-verified-personal-email-foundation-and-households-registration.sql", "utf8");
const manifest = readFileSync("supabase/deployment/2026-11-22-madhouse-launch-migrations.txt", "utf8");

test("verified email RPC serializes same-address verification and rejects current duplicate emails", () => {
  const verifyStart = migration.indexOf("create or replace function public.club_verify_member_personal_email");
  const verifyEnd = migration.indexOf("create or replace function public.club_imported_member_email_is_ambiguous", verifyStart);
  const verify = migration.slice(verifyStart, verifyEnd);
  assert.ok(verifyStart >= 0 && verifyEnd > verifyStart);
  assert.match(verify, /pg_advisory_xact_lock\(hashtextextended\(p_organisation_id::text,0\)\)/);
  assert.ok(verify.indexOf("pg_advisory_xact_lock") < verify.indexOf("lower(btrim(coalesce(other.email,'')))=email_value"));
  assert.match(verify, /This email is shared by another member record/);
  assert.match(verify, /for update;[\s\S]*select \* into c[\s\S]*for update/);
  assert.match(migration, /create table if not exists public\.club_member_activation_email_verifications/i);
  assert.match(migration, /unique \(organisation_id,customer_id\)/i);
  assert.match(migration, /enable row level security[\s\S]*revoke all on table public\.club_member_activation_email_verifications/i);
});

test("per-customer verification overrides historical imports, never another current customer or linked account", () => {
  assert.match(migration, /drop index if exists public\.club_member_activation_email_verifications_unique_email/i);
  assert.match(migration, /v\.customer_id=p_customer_id[\s\S]*v\.email_normalized=lower\(btrim\(p_email\)\)[\s\S]*then\s+return false/i);
  assert.match(migration, /linked\.user_id=u\.id[\s\S]*linked\.id<>c\.id[\s\S]*using errcode='23505'/);
  assert.match(migration, /coalesce\(cc\.row_count,0\)>1 then 'shared_or_ambiguous_email'/);
  assert.match(migration, /\(coalesce\(ic\.row_count,0\)>1 or hc\.customer_id is not null\) and sve\.customer_id is null/);
  assert.match(migration, /sve\.customer_id=c\.id and sve\.email_normalized=c\.normalized_email/);
  assert.doesNotMatch(migration, /delete\s+from\s+public\.club_member_activation_email_verifications/i);
});

test("invitation and account claim paths recheck the canonical candidate state", () => {
  assert.match(invitations, /v_state:=public\.club_madhouse_member_activation_candidate_state\(v_customer\.id\)/);
  assert.match(invitations, /v_state:=public\.club_madhouse_member_activation_candidate_state\(c\.id\)/);
  assert.match(claims, /v_state:=public\.club_madhouse_member_activation_candidate_state\(c\.id\)/);
});

test("Club action surfaces safe database failure classes rather than the old generic message", () => {
  assert.match(action, /code === "42501"/);
  assert.match(action, /code === "23505"/);
  assert.match(action, /code === "22023"/);
  assert.match(action, /Email verification failed \(\$\{code\}\)/);
  assert.doesNotMatch(action, /Email verification could not be recorded\. Confirm the address matches this member/);
});

test("forward migration ledger registration matches the migration checksum and excludes the incomplete predecessor", () => {
  const checksum = createHash("sha256").update(migration).digest("hex");
  assert.match(registration, new RegExp(checksum));
  assert.match(registration, /supabase\/migrations\/2027-03-31-madhouse-verified-personal-email-foundation-and-households\.sql/);
  assert.match(manifest, /2027-03-31-madhouse-verified-personal-email-foundation-and-households\.sql/);
  assert.doesNotMatch(manifest, /2027-03-30-madhouse-verified-personal-email-household-override\.sql/);
});
