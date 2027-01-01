import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createMemberLinkCode, memberLinkCodeDigest, memberLinkDigest, normalizeMemberLinkEmail } from "../lib/madhouse-member-link-recovery";

const sql = readFileSync("supabase/migrations/2027-04-58-madhouse-secure-member-account-link-recovery.sql", "utf8");
const start = readFileSync("app/api/member/account-link-recovery/start/route.ts", "utf8");
const verify = readFileSync("app/api/member/account-link-recovery/verify/route.ts", "utf8");
const page = readFileSync("app/member-hub/link/page.tsx", "utf8");
const join = readFileSync("app/join/[clubSlug]/page.tsx", "utf8");

test("link recovery normalises only valid emails and creates high-entropy numeric codes", () => {
  assert.equal(normalizeMemberLinkEmail("  Member@Example.test "), "member@example.test");
  assert.equal(normalizeMemberLinkEmail("name@invalid"), null);
  assert.equal(normalizeMemberLinkEmail("no-at.example.test"), null);
  const code = createMemberLinkCode();
  assert.match(code, /^\d{8}$/);
});

test("verification digests are keyed, scoped and bound to the signed-in R12 user", () => {
  const secret = "x".repeat(40);
  const first = memberLinkCodeDigest(secret, "user-a", "member@example.test", "12345678");
  assert.match(first, /^[a-f0-9]{64}$/);
  assert.notEqual(first, memberLinkCodeDigest(secret, "user-b", "member@example.test", "12345678"));
  assert.notEqual(first, memberLinkCodeDigest(secret, "user-a", "other@example.test", "12345678"));
  assert.notEqual(first, memberLinkCodeDigest("y".repeat(40), "user-a", "member@example.test", "12345678"));
  assert.notEqual(memberLinkDigest(secret, "email", "member@example.test"), memberLinkDigest(secret, "ip", "member@example.test"));
});

test("member link APIs require same-origin verified accounts and use generic start responses", () => {
  assert.match(start, /request\.headers\.get\("origin"\).*new URL\(request\.url\)\.origin/);
  assert.match(start, /user\.email_confirmed_at/);
  assert.match(start, /club_begin_madhouse_member_link_recovery/);
  assert.match(start, /If we found one safe match/);
  assert.match(start, /deliverNotification/);
  assert.match(verify, /club_verify_madhouse_member_link_recovery/);
  assert.match(verify, /p_user_id: user\.id/);
  assert.doesNotMatch(start, /console\.(?:log|error)\([^\n]*(?:originalEmail:\s*originalEmail|recipientEmail:\s*originalEmail|code:\s*code)/i);
});

test("recovery is visible in Member linking and public onboarding without changing joining gates", () => {
  assert.match(page, /MadhouseMemberLinkRecovery/);
  assert.match(join, /Already a Madhouse member\?/);
  assert.match(join, /href="\/member-hub\/link"/);
});

test("database proofs are service-only, rate-limited, single-use and preserve canonical records", () => {
  assert.match(sql, /revoke all on public\.club_madhouse_member_link_recovery from public,anon,authenticated,service_role/);
  assert.match(sql, /grant execute on function public\.club_begin_madhouse_member_link_recovery[\s\S]*to service_role/);
  assert.match(sql, /grant execute on function public\.club_verify_madhouse_member_link_recovery[\s\S]*to service_role/);
  assert.match(sql, /interval '15 minutes'/);
  assert.match(sql, /attempts\+1>=5/);
  assert.match(sql, /expires_at>now\(\)/);
  assert.match(sql, /pg_advisory_xact_lock/);
  assert.match(sql, /madhouse-member-link-ip:/);
  assert.match(sql, /unmatched valid lookups[\s\S]*state,expires_at\)[\s\S]*'closed'/);
  const beginLock = sql.indexOf("pg_advisory_xact_lock(hashtextextended('madhouse-member-link:'||p_user_id::text,0))", sql.indexOf("create or replace function public.club_begin_madhouse_member_link_recovery"));
  const beginRecoveryWrite = sql.indexOf("update public.club_madhouse_member_link_recovery set state='expired'", beginLock);
  const verifyLock = sql.indexOf("pg_advisory_xact_lock(hashtextextended('madhouse-member-link:'||p_user_id::text,0))", sql.indexOf("create or replace function public.club_verify_madhouse_member_link_recovery"));
  const verifyRecoveryRead = sql.indexOf("from public.club_madhouse_member_link_recovery x", verifyLock);
  assert.ok(beginLock >= 0 && beginRecoveryWrite > beginLock, "start must lock user before challenge rows");
  assert.ok(verifyLock >= 0 && verifyRecoveryRead > verifyLock, "verify must lock user before challenge rows");
  assert.match(sql, /member\.account_self_claimed/);
  assert.match(sql, /update public\.club_customers set user_id=p_user_id,updated_at=now\(\)/);
  assert.doesNotMatch(sql, /update public\.club_customers set[^;]*email\s*=/i);
  assert.doesNotMatch(sql, /update public\.club_memberships set/i);
});
