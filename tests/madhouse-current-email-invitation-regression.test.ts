import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const migration = readFileSync(new URL("../supabase/migrations/2027-04-16-madhouse-activation-email-identity-scope.sql", import.meta.url), "utf8");
const applied = readFileSync(new URL("../supabase/migrations/2027-02-12-madhouse-member-self-service-activation-invitations.sql", import.meta.url), "utf8");

test("shared-email invitation eligibility uses distinct normalized current customer identities", () => {
  const candidate = migration.slice(migration.indexOf("do $candidate_classifier$"), migration.indexOf("$candidate_classifier$;"));
  const preview = migration.slice(migration.indexOf("do $preview_classifier$"), migration.indexOf("$preview_classifier$;"));
  assert.match(candidate, /count\(distinct other\.id\)[\s\S]*lower\(btrim\(coalesce\(other\.email,''\)\)\)=v_email/);
  assert.match(candidate, /replacement:=\$q\$if \(select count\(distinct other\.id\)/);
  assert.match(preview, /count\(distinct c\.id\)::integer row_count/);
  assert.match(preview, /when coalesce\(cc\.row_count,0\)>1 then 'shared_or_ambiguous_email'/);
  assert.match(preview, /definition:=replace\(definition,needle,''\)/);
});

test("existing Auth ownership conflicts and safe invitation revalidation remain enforced", () => {
  assert.match(applied, /if v_auth_user is not null and exists\(select 1 from public\.club_customers other[\s\S]*return 'account_link_conflict'/);
  assert.match(migration, /club_madhouse_member_activation_candidate_state\(v_customer\.id\)/);
  assert.match(migration, /invite_status='exception' and eligibility='eligible' then 'eligible'/);
  assert.match(migration, /or invite_status='exception'/);
  assert.match(migration, /has_function_privilege\('anon','public\.club_queue_madhouse_member_activation_invitations/);
});

test("shared memberships, billing ownership, PINs, and invitation redemption are not mutated", () => {
  assert.doesNotMatch(migration, /update public\.club_membership_holders|update public\.club_membership_shared_contracts|update public\.club_membership_billing_arrangements|update public\.club_person_access_credentials/);
  assert.doesNotMatch(migration, /delete from public\.|insert into public\.club_membership_holders|insert into public\.club_membership_shared_contracts/);
  assert.match(applied, /create or replace function public\.club_queue_madhouse_member_activation_invitations/);
  assert.match(migration, /if position\(needle in definition\)=0 then raise exception/);
});

test("forward-migration rewrite guards match the installed classifier source text", () => {
  const previewApplied = readFileSync(new URL("../supabase/migrations/2027-02-15-madhouse-member-activation-import-row-deduplication.sql", import.meta.url), "utf8");
  const candidateBlock = migration.slice(migration.indexOf("do $candidate_classifier$"), migration.indexOf("$candidate_classifier$;"));
  const previewBlock = migration.slice(migration.indexOf("do $preview_classifier$"), migration.indexOf("$preview_classifier$;"));
  const candidateNeedle = candidateBlock.match(/needle:=\$q\$([\s\S]*?)\$q\$;/)?.[1];
  const previewNeedles = [...previewBlock.matchAll(/needle:=\$q\$([\s\S]*?)\$q\$;/g)].map(match => match[1]);
  assert.ok(candidateNeedle);
  assert.ok(applied.includes(candidateNeedle));
  assert.equal(previewNeedles.length, 5);
  for (const needle of previewNeedles) assert.ok(previewApplied.includes(needle), `preview patch needle is not present: ${needle.slice(0, 70)}`);
  assert.match(migration, /club_preview_madhouse_member_activation_invitations_acceptance_\(uuid\)/);
  assert.match(migration, /pg_get_functiondef\('public\.club_preview_madhouse_member_activation_invitations_acceptance_\(uuid\)'::regprocedure\) into preview_definition/);
  assert.match(migration, /pg_get_functiondef\('public\.club_preview_madhouse_member_activation_invitations\(uuid\)'::regprocedure\) into wrapper_definition/);
});
