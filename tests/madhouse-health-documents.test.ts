import { test } from "node:test";
import assert from "node:assert/strict";
import { inflateSync } from "node:zlib";
import { MADHOUSE_HEALTH_DECLARATION, MADHOUSE_READINESS_QUESTIONS, readinessNeedsAdvice, readinessGuidance } from "../lib/madhouse-health-screening-content";
import { decryptReadinessAnswers, encryptReadinessAnswers, validReadinessAnswers } from "../lib/madhouse-health-screening";
import { createMadhouseHealthPdfs } from "../lib/madhouse-health-pdf";

const answers = Object.fromEntries(MADHOUSE_READINESS_QUESTIONS.map(question => [question.key, "no"])) as Record<(typeof MADHOUSE_READINESS_QUESTIONS)[number]["key"], "yes" | "no" | "unsure">;

test("original Madhouse screening has complete answer validation and gives non-clearance medical guidance", () => {
  assert.equal(MADHOUSE_READINESS_QUESTIONS.length, 7);
  assert.equal(validReadinessAnswers(answers), true);
  assert.equal(readinessNeedsAdvice(answers), false);
  assert.match(readinessGuidance(answers), /not medical clearance/i);
  assert.equal(readinessNeedsAdvice({ ...answers, chest_discomfort: "unsure" }), true);
  assert.match(readinessGuidance({ ...answers, chest_discomfort: "yes" }), /seek appropriate medical advice/i);
  assert.match(MADHOUSE_HEALTH_DECLARATION, /Nothing in this declaration excludes or restricts Madhouse Gym's liability for negligence/);
});

test("health answers encrypt with user/version binding and fail closed on tampering", () => {
  const secret = Buffer.alloc(32, 7).toString("base64");
  const encrypted = encryptReadinessAnswers({ userId: "member-a", version: "screen-v1", answers, secret });
  assert.deepEqual(decryptReadinessAnswers({ userId: "member-a", version: "screen-v1", ...encrypted, secret }), answers);
  assert.throws(() => decryptReadinessAnswers({ userId: "member-b", version: "screen-v1", ...encrypted, secret }));
  assert.throws(() => decryptReadinessAnswers({ userId: "member-a", version: "screen-v2", ...encrypted, secret }));
  assert.equal(validReadinessAnswers({ ...answers, unknown: "yes" }), false);
});

test("personalised PDFs use the original exercise-readiness name and encrypt the screening attachment", async () => {
  const docs = await createMadhouseHealthPdfs({
    name: "Test Member", email: "member@example.test", completedAt: "2026-12-14T12:00:00.000Z",
    screeningTitle: "Madhouse readiness screening", screeningVersion: "v1",
    questions: MADHOUSE_READINESS_QUESTIONS.map(question => ({ ...question })), answers, privateScreening: false,
    declarationTitle: "Health, Safety and Exercise Declaration", declarationVersion: "v1", declarationBody: MADHOUSE_HEALTH_DECLARATION,
    termsVersion: "terms-v1", termsContent: "Approved terms content", termsAcceptedAt: "2026-12-14T12:00:00.000Z",
  }, "Strong-test-password-9284");
  assert.deepEqual(docs.map(doc => doc.filename), ["Completed Exercise Readiness Questionnaire.pdf", "Health and Safety Declaration.pdf", "Membership Terms and Conditions.pdf"]);
  assert.ok(docs.every(doc => doc.content.subarray(0, 5).toString() === "%PDF-"));
  assert.match(docs[0].content.toString("latin1"), /\/Encrypt/);
  assert.equal(docs[0].encrypted, true);
  assert.equal(docs[1].encrypted, false);
  assert.equal(docs[2].encrypted, false);
  assert.doesNotMatch(docs[0].content.toString("latin1"), /PAR-Q\+/);
});

test("private screening copy does not imply that declined answers were retained", async () => {
  const docs = await createMadhouseHealthPdfs({
    name: "Private Member", email: "private@example.test", completedAt: "2026-12-14T12:00:00.000Z",
    screeningTitle: "Madhouse readiness screening", screeningVersion: "v1", questions: MADHOUSE_READINESS_QUESTIONS.map(question => ({ ...question })),
    privateScreening: true, declarationTitle: "Health, Safety and Exercise Declaration", declarationVersion: "v1", declarationBody: MADHOUSE_HEALTH_DECLARATION,
    termsVersion: "terms-v1", termsContent: "Approved terms content", termsAcceptedAt: "2026-12-14T12:00:00.000Z",
  });
  const pdf = docs[0].content.toString("latin1");
  const readableStreams = [...pdf.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)].map(match => {
    try { return inflateSync(Buffer.from(match[1], "latin1")).toString("latin1"); } catch { return ""; }
  }).join("\n");
  const decodedText = readableStreams.replace(/<([0-9a-f]+)>/gi, (_match, hex: string) => Buffer.from(hex, "hex").toString("latin1"))
    .replace(/-?\d+(?:\.\d+)?/g, "").replace(/\s+/g, " ");
  const compactText = decodedText.replace(/\s+/g, "").toLowerCase();
  assert.match(compactText, /completedprivately/);
  assert.match(compactText, /answerswerenotsaved/);
  assert.doesNotMatch(compactText, /chestdiscomfort\(answer\)(yes|no|unsure)/);
});

test("actual joining action enforces current versions, explicit storage consent and server-derived advice", async () => {
  const { readFileSync } = await import("node:fs");
  const action = readFileSync("app/club/join/actions.ts", "utf8");
  assert.match(action, /getCurrentMadhouseHealthScreening\(input\.organisationId\)/);
  assert.match(action, /input\.screeningVersionId !== current\.id/);
  assert.match(action, /readinessNeedsAdvice\(input\.screeningAnswers\)/);
  assert.match(action, /input\.explicitHealthDataConsent/);
  assert.match(action, /encryptReadinessAnswers\(/);
  assert.match(action, /club_record_madhouse_health_screening/);
  assert.match(action, /club_attach_madhouse_health_screening_to_join/);
  assert.doesNotMatch(action, /console\.(log|error)\([^\n]*(screeningAnswers|answers_ciphertext)/);
});

test("member document download uses the authenticated account, tenant pinning and private no-store responses", async () => {
  const { readFileSync } = await import("node:fs");
  const route = readFileSync("app/api/member-hub/documents/[kind]/route.ts", "utf8");
  assert.match(route, /auth\.getUser\(\)/);
  assert.match(route, /club_get_my_madhouse_health_documents/);
  assert.match(route, /orgId !== allowedOrg/);
  assert.match(route, /private, no-store, max-age=0/);
  assert.match(route, /decryptReadinessAnswers\(/);
  assert.doesNotMatch(route, /console\.(log|error)\(/);
});

test("health migration keeps answer storage and email attachment delivery off until their safeguards are enabled", async () => {
  const { readFileSync } = await import("node:fs");
  const migration = readFileSync("supabase/migrations/2026-12-14-madhouse-health-screening-documents.sql", "utf8");
  const worker = readFileSync("app/api/internal/notification-worker/route.ts", "utf8");
  assert.match(migration, /encrypted_answer_storage_enabled boolean not null default false/);
  assert.match(migration, /encrypted_email_delivery_enabled boolean not null default false/);
  assert.match(migration, /answers_ciphertext text/);
  assert.match(migration, /revoke all on public\.club_madhouse_health_processing_policy[\s\S]*from public, anon, authenticated/);
  assert.match(migration, /grant execute on function public\.club_record_madhouse_health_screening[\s\S]*to service_role/);
  assert.doesNotMatch(migration, /grant execute on function public\.club_record_madhouse_health_screening[^;]*to authenticated/);
  assert.match(worker, /R12_MADHOUSE_HEALTH_DOCUMENT_EMAIL_ENABLED === "true"/);
  assert.match(worker, /policy\?\.encrypted_email_delivery_enabled === true/);
  assert.match(worker, /deriveMadhouseHealthPdfPassword/);
  assert.doesNotMatch(migration, /join public\.club_madhouse_health_processing_policy policy on policy\.organisation_id=v\.organisation_id and policy\.health_collection_enabled/);
  assert.match(migration, /if p_answers_stored and \(not v_policy\.health_collection_enabled or not v_policy\.encrypted_answer_storage_enabled/);
  assert.match(migration, /club_withdraw_madhouse_health_answer_storage/);
  assert.match(migration, /health\.superseded_answers_deleted/);
  assert.match(worker, /Completed Exercise Readiness/);
  assert.doesNotMatch(worker, /club_purge_madhouse_health_screenings/);
  const cron = JSON.parse(readFileSync("vercel.json", "utf8")) as { crons: Array<{ path: string }> };
  assert.ok(cron.crons.some(item => item.path === "/api/internal/health-retention-worker"));
  const retentionWorker = readFileSync("app/api/internal/health-retention-worker/route.ts", "utf8");
  assert.match(retentionWorker, /verifyInternalWorkerAuth/);
  assert.match(retentionWorker, /club_purge_madhouse_health_screenings/);
});

test("Member Shop card split uses the payment attempt hold/capture pipeline and canonical Products and Services route", async () => {
  const { readFileSync } = await import("node:fs");
  const action = readFileSync("app/club/shop/actions.ts", "utf8");
  const migration = readFileSync("supabase/migrations/2026-12-15-madhouse-balance-card-split.sql", "utf8");
  const webhook = readFileSync("supabase/migrations/2026-09-27-club-payment-attempts-split-tender.sql", "utf8");
  const ui = readFileSync("components/club-shop.tsx", "utf8");
  assert.match(action, /club_begin_stripe_commerce_split_attempt/);
  assert.match(action, /external_amount_minor/);
  assert.match(migration, /club_create_payment_attempt\(p_organisation_id,o\.id,p_balance_amount_minor,'card',o\.total_minor-p_balance_amount_minor/);
  assert.match(migration, /stripe_merchant_entity='madhouse_products_services'/);
  assert.match(webhook, /update public\.club_balance_holds set status='released'/);
  assert.match(webhook, /status='captured'/);
  assert.match(ui, /Balance \+ card/);
  assert.match(ui, /hold is captured only after Stripe confirms/);
});
