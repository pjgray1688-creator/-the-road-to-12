import { NextRequest, NextResponse } from "next/server";
import { createHash } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { deliverNotification, madhouseCustomerEmailAvailable, notificationConfig, notificationTransportAvailable } from "@/lib/notification-provider";
import { renderNotification, type NotificationTemplateKey } from "@/lib/notification-templates";
import { createMadhouseHealthPdfs, deriveMadhouseHealthPdfPassword } from "@/lib/madhouse-health-pdf";
import { decryptReadinessAnswers, healthAnswerEncryptionReady, healthDocumentPasswordReady } from "@/lib/madhouse-health-screening";
import { NOTIFICATION_MAX_ATTEMPTS, notificationWorkerLimits, shouldRetry, retryDelaySeconds, workerId } from "@/lib/notification-worker";
import { verifyInternalWorkerAuth } from "@/lib/internal-worker-auth";
import { renderMadhouseApparelEmail } from "@/lib/madhouse-apparel-email";
import { deriveMemberInvitationToken, maskInvitationEmail, validInvitationSecret, verifyMemberInvitationToken, memberInvitationUrl } from "@/lib/madhouse-member-invitation-token";
import { isMadhouseAcceptanceRecipient, madhouseInvitationDeliveryMode } from "@/lib/madhouse-acceptance";
import { MADHOUSE_PRODUCTION_ORGANISATION_ID } from "@/lib/madhouse-catalogue";
import { renderMadhousePtPayPalRequestEmail, renderMadhouseTransformationPayPalRequestEmail } from "@/lib/madhouse-transformation-email";

export const runtime = "nodejs";
export const maxDuration = 300;

function admin() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error("Notification worker database configuration is missing");
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

export async function GET(request: NextRequest) {
  const auth = verifyInternalWorkerAuth(request, [process.env.R12_NOTIFICATION_WORKER_SECRET, process.env.CRON_SECRET]);
  if (auth === "missing_configuration") return NextResponse.json({ error: "Notification worker authentication is not configured" }, { status: 503 });
  if (auth === "unauthorized") return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const apparelSenderReady = madhouseCustomerEmailAvailable();
  const r12TransportReady = notificationTransportAvailable();
  let operation = "database_configuration";
  try {
    const client = admin();
    if (!r12TransportReady && !apparelSenderReady) {
      return NextResponse.json({ error: "Notification delivery is unavailable; no intents were claimed." }, { status: 503 });
    }
    operation = "apparel_outbox";
    const { data: apparelRows, error: apparelError } = apparelSenderReady
      ? await client.from("club_madhouse_apparel_email_outbox").select("id,order_id,event_key,recipient_email,template_key,attempts,state").in("state", ["queued", "failed", "sending"]).lt("attempts", NOTIFICATION_MAX_ATTEMPTS).or(`next_attempt_at.is.null,next_attempt_at.lte.${new Date().toISOString()}`).order("created_at", { ascending: true }).limit(30)
      : { data: [], error: null };
    if (apparelError) throw apparelError;
    let apparelSent = 0; let apparelSuppressed = 0; let apparelFailed = 0;
    for (const candidate of apparelRows ?? []) {
      const { data: claimed, error: claimError } = await client.from("club_madhouse_apparel_email_outbox")
        .update({ state: "sending", attempts: Number(candidate.attempts ?? 0) + 1, next_attempt_at: new Date(Date.now() + 15 * 60_000).toISOString() })
        .eq("id", candidate.id).in("state", ["queued", "failed", "sending"])
        .lt("attempts", NOTIFICATION_MAX_ATTEMPTS).or(`next_attempt_at.is.null,next_attempt_at.lte.${new Date().toISOString()}`).select("id").maybeSingle();
      if (claimError || !claimed) continue;
      const { data: context, error: contextError } = await client.rpc("club_get_madhouse_apparel_email_context", { p_order_id: candidate.order_id });
      if (contextError || !context) {
        const attempt = Number(candidate.attempts ?? 0) + 1;
        const retry = shouldRetry(attempt, !!contextError);
        await client.from("club_madhouse_apparel_email_outbox").update({ state: retry ? "queued" : "failed",
          next_attempt_at: retry ? new Date(Date.now() + retryDelaySeconds(attempt) * 1000).toISOString() : null,
          last_error_code: contextError?.code ?? "apparel_email_context_unavailable" }).eq("id", candidate.id).eq("state", "sending");
        apparelFailed++; continue;
      }
      try {
        const message = renderMadhouseApparelEmail(candidate.template_key, context as Parameters<typeof renderMadhouseApparelEmail>[1]);
      const delivery = await deliverNotification({ id: candidate.id, recipientEmail: candidate.recipient_email, sender: "apparel", senderName: "Madhouse Gym", senderAddress: "contact@madhousegym.online", replyTo: { name: "Madhouse Gym", address: "contact@madhousegym.online" }, ...message });
        const attempt = Number(candidate.attempts ?? 0) + 1;
        const retry = !delivery.ok && delivery.state === "failed" && shouldRetry(attempt, delivery.retryable);
        const state = delivery.ok ? "sent" : delivery.state === "unavailable" ? "suppressed" : retry ? "queued" : "failed";
        const { error: stateError } = await client.from("club_madhouse_apparel_email_outbox").update({ state, subject: message.subject,
          html_body: message.html, text_body: message.text, provider_reference: delivery.ok ? delivery.reference : null,
          sent_at: delivery.ok ? new Date().toISOString() : null,
          next_attempt_at: retry ? new Date(Date.now() + retryDelaySeconds(attempt) * 1000).toISOString() : null,
          last_error_code: delivery.ok ? null : delivery.code }).eq("id", candidate.id).eq("state", "sending");
        if (stateError) apparelFailed++; else if (delivery.ok) apparelSent++; else if (state === "suppressed") apparelSuppressed++; else apparelFailed++;
      } catch {
        const attempt = Number(candidate.attempts ?? 0) + 1;
        const retry = shouldRetry(attempt, true);
        await client.from("club_madhouse_apparel_email_outbox").update({ state: retry ? "queued" : "failed",
          next_attempt_at: retry ? new Date(Date.now() + retryDelaySeconds(attempt) * 1000).toISOString() : null,
          last_error_code: "apparel_email_processing_failed" }).eq("id", candidate.id).eq("state", "sending");
        apparelFailed++;
      }
    }
    if (apparelSenderReady) {
      operation = "transformation_paypal_request_email";
      const { data: requests, error: requestError } = await client.from("club_madhouse_transformation_paypal_requests")
        .select("id,request_reference,intake_code,user_id,customer_id,commerce_order_id,quoted_amount_minor,email_attempts,email_state")
        .in("email_state", ["queued", "failed", "sending"]).lt("email_attempts", NOTIFICATION_MAX_ATTEMPTS)
        .or(`email_next_attempt_at.is.null,email_next_attempt_at.lte.${new Date().toISOString()}`).order("created_at", { ascending: true }).limit(20);
      if (requestError) throw requestError;
      for (const candidate of requests ?? []) {
        const attempt = Number(candidate.email_attempts ?? 0) + 1;
        const { data: claimed, error: claimError } = await client.from("club_madhouse_transformation_paypal_requests")
          .update({ email_state: "sending", email_attempts: attempt, email_next_attempt_at: new Date(Date.now() + 15 * 60_000).toISOString() })
          .eq("id", candidate.id).eq("email_state", candidate.email_state).lt("email_attempts", NOTIFICATION_MAX_ATTEMPTS)
          .or(`email_next_attempt_at.is.null,email_next_attempt_at.lte.${new Date().toISOString()}`).select("id").maybeSingle();
        if (claimError || !claimed) continue;
        const { data: account } = await client.auth.admin.getUserById(String(candidate.user_id));
        const { data: customer } = candidate.customer_id ? await client.from("club_customers").select("display_name").eq("id", candidate.customer_id).eq("organisation_id", MADHOUSE_PRODUCTION_ORGANISATION_ID).maybeSingle() : { data: null };
        const memberEmail = account.user?.email?.trim() ?? "";
        if (!memberEmail) {
          await client.from("club_madhouse_transformation_paypal_requests").update({ email_state: "failed", email_error_code: "member_email_unavailable", email_next_attempt_at: null }).eq("id", candidate.id).eq("email_state", "sending");
          continue;
        }
        const memberName = String(customer?.display_name ?? account.user?.user_metadata?.full_name ?? memberEmail);
        const message = renderMadhouseTransformationPayPalRequestEmail({ memberName, memberEmail, intakeCode: String(candidate.intake_code), amountMinor: Number(candidate.quoted_amount_minor), reference: String(candidate.request_reference) });
        const delivery = await deliverNotification({ id: `madhouse-transformation-paypal:${candidate.id}`, recipientEmail: "contact@madhousegym.online", sender: "apparel", senderName: "Madhouse Gym", senderAddress: "contact@madhousegym.online", replyTo: { name: "Madhouse Gym", address: "contact@madhousegym.online" }, ...message });
        const retry = !delivery.ok && delivery.state === "failed" && shouldRetry(attempt, delivery.retryable);
        await client.from("club_madhouse_transformation_paypal_requests").update({ email_state: delivery.ok ? "sent" : delivery.state === "unavailable" ? "suppressed" : retry ? "queued" : "failed", email_sent_at: delivery.ok ? new Date().toISOString() : null, email_provider_reference: delivery.ok ? delivery.reference : null, email_error_code: delivery.ok ? null : delivery.code, email_next_attempt_at: retry ? new Date(Date.now() + retryDelaySeconds(attempt) * 1000).toISOString() : null }).eq("id", candidate.id).eq("email_state", "sending");
      }
      operation = "pt_paypal_request_email";
      const { data: ptRequests, error: ptRequestError } = await client.from("club_madhouse_pt_paypal_requests")
        .select("id,request_reference,user_id,customer_id,commerce_order_id,product_name,quoted_amount_minor,email_attempts,email_state")
        .in("email_state", ["queued", "failed", "sending"]).lt("email_attempts", NOTIFICATION_MAX_ATTEMPTS)
        .or(`email_next_attempt_at.is.null,email_next_attempt_at.lte.${new Date().toISOString()}`).order("created_at", { ascending: true }).limit(20);
      if (ptRequestError && ptRequestError.code !== "42P01" && ptRequestError.code !== "PGRST205") throw ptRequestError;
      if (ptRequestError) console.warn("[notification-worker] PT PayPal outbox is unavailable; apply the guarded PT PayPal migration before enabling these requests.");
      for (const candidate of ptRequests ?? []) {
        const attempt = Number(candidate.email_attempts ?? 0) + 1;
        const { data: claimed, error: claimError } = await client.from("club_madhouse_pt_paypal_requests")
          .update({ email_state: "sending", email_attempts: attempt, email_next_attempt_at: new Date(Date.now() + 15 * 60_000).toISOString() })
          .eq("id", candidate.id).eq("email_state", candidate.email_state).lt("email_attempts", NOTIFICATION_MAX_ATTEMPTS)
          .or(`email_next_attempt_at.is.null,email_next_attempt_at.lte.${new Date().toISOString()}`).select("id").maybeSingle();
        if (claimError || !claimed) continue;
        const { data: account } = await client.auth.admin.getUserById(String(candidate.user_id));
        const { data: customer } = candidate.customer_id ? await client.from("club_customers").select("display_name").eq("id", candidate.customer_id).eq("organisation_id", MADHOUSE_PRODUCTION_ORGANISATION_ID).maybeSingle() : { data: null };
        const memberEmail = account.user?.email?.trim() ?? "";
        if (!memberEmail) {
          await client.from("club_madhouse_pt_paypal_requests").update({ email_state: "failed", email_error_code: "member_email_unavailable", email_next_attempt_at: null }).eq("id", candidate.id).eq("email_state", "sending");
          continue;
        }
        const memberName = String(customer?.display_name ?? account.user?.user_metadata?.full_name ?? memberEmail);
        const message = renderMadhousePtPayPalRequestEmail({ memberName, memberEmail, productName: String(candidate.product_name), amountMinor: Number(candidate.quoted_amount_minor), reference: String(candidate.request_reference), orderId: String(candidate.commerce_order_id) });
        const delivery = await deliverNotification({ id: `madhouse-pt-paypal:${candidate.id}`, recipientEmail: "contact@madhousegym.online", sender: "apparel", senderName: "Madhouse Gym", senderAddress: "contact@madhousegym.online", replyTo: { name: "Madhouse Gym", address: "contact@madhousegym.online" }, ...message });
        const retry = !delivery.ok && delivery.state === "failed" && shouldRetry(attempt, delivery.retryable);
        await client.from("club_madhouse_pt_paypal_requests").update({ email_state: delivery.ok ? "sent" : delivery.state === "unavailable" ? "suppressed" : retry ? "queued" : "failed", email_sent_at: delivery.ok ? new Date().toISOString() : null, email_provider_reference: delivery.ok ? delivery.reference : null, email_error_code: delivery.ok ? null : delivery.code, email_next_attempt_at: retry ? new Date(Date.now() + retryDelaySeconds(attempt) * 1000).toISOString() : null }).eq("id", candidate.id).eq("email_state", "sending");
      }
    }
    if (r12TransportReady) {
      operation = "member_broadcast_email_outbox";
      const { data: broadcastRows, error: broadcastError } = await client.from("club_madhouse_member_broadcast_email_outbox")
        .select("id,target_email,title,body,app_path,attempts,state")
        .in("state", ["queued", "failed", "sending"]).lt("attempts", NOTIFICATION_MAX_ATTEMPTS)
        .or(`next_attempt_at.is.null,next_attempt_at.lte.${new Date().toISOString()}`).order("created_at", { ascending: true }).limit(30);
      if (broadcastError) throw broadcastError;
      for (const candidate of broadcastRows ?? []) {
        const attempt = Number(candidate.attempts ?? 0) + 1;
        const { data: claimedRow, error: claimError } = await client.from("club_madhouse_member_broadcast_email_outbox")
          .update({ state: "sending", attempts: attempt, next_attempt_at: new Date(Date.now() + 15 * 60_000).toISOString() })
          .eq("id", candidate.id).eq("state", candidate.state).lt("attempts", NOTIFICATION_MAX_ATTEMPTS)
          .or(`next_attempt_at.is.null,next_attempt_at.lte.${new Date().toISOString()}`).select("id").maybeSingle();
        if (claimError || !claimedRow) continue;
        const base = notificationConfig().appBaseUrl.replace(/\/$/, "");
        const href = typeof candidate.app_path === "string" && candidate.app_path.startsWith("/member-hub/") && !candidate.app_path.startsWith("//") ? `${base}${candidate.app_path}` : null;
        const escapeHtml = (value: string) => value.replace(/[&<>"']/g, character => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" })[character]!);
        const title = String(candidate.title); const body = String(candidate.body);
        const link = href ? `<p><a href="${escapeHtml(href)}">Open in R12 Member</a></p>` : "";
        const delivery = await deliverNotification({ id: String(candidate.id), recipientEmail: String(candidate.target_email), sender: "members", subject: title, text: href ? `${body}\n\nOpen in R12 Member: ${href}` : body, html: `<h1>${escapeHtml(title)}</h1><p>${escapeHtml(body).replace(/\n/g,"<br>")}</p>${link}` });
        const retry = !delivery.ok && delivery.state === "failed" && shouldRetry(attempt, delivery.retryable);
        await client.from("club_madhouse_member_broadcast_email_outbox").update({ state: delivery.ok ? "sent" : delivery.state === "unavailable" ? "suppressed" : retry ? "queued" : "failed", provider_reference: delivery.ok ? delivery.reference : null, sent_at: delivery.ok ? new Date().toISOString() : null, error_code: delivery.ok ? null : delivery.code, next_attempt_at: retry ? new Date(Date.now() + retryDelaySeconds(attempt) * 1000).toISOString() : null }).eq("id", candidate.id).eq("state", "sending");
      }
    }
    if (!r12TransportReady) return NextResponse.json({ apparelSent, apparelSuppressed, apparelFailed, apparelBlocked: !apparelSenderReady, error: "R12 notification delivery adapter is unavailable." }, { status: 503 });
    operation = "generate_intents";
    const { error: generationError } = await client.rpc("club_generate_notification_intents");
    if (generationError) throw generationError;
    const limits = notificationWorkerLimits();
    const startedAt = Date.now();
    let claimed = 0; let sent = 0; let unavailable = 0; let failed = 0; let stateUpdateFailures = 0; let batches = 0;
    let madhouseInvitationsClaimed = 0;
    const invitationSecret = process.env.R12_MADHOUSE_MEMBER_INVITATION_TOKEN_SECRET;
    const invitationMode = madhouseInvitationDeliveryMode();
    const invitationDeliveryEnabled = invitationMode.enabled
      && validInvitationSecret(invitationSecret) && madhouseCustomerEmailAvailable();
    const processRow = async (row: { id: string; target_email: string; template_key: NotificationTemplateKey; payload: Record<string, unknown> | null; attempts: number }) => {
      let payload = row.payload ?? {};
      let attachments: Array<{ filename: string; contentType: "application/pdf"; content: Buffer }> | undefined;
      if (row.template_key === "madhouse_join_welcome") {
        const content = typeof payload.termsContent === "string" ? payload.termsContent : "";
        const digest = typeof payload.termsSha256 === "string" ? payload.termsSha256 : "";
        const expectedDigest = content ? createHash("sha256").update(content, "utf8").digest("hex") : "";
        const acceptedAt = typeof payload.termsAcceptedAt === "string" ? Date.parse(payload.termsAcceptedAt) : NaN;
        const version = typeof payload.termsVersion === "string" ? payload.termsVersion.trim() : "";
        const privacyUrl = typeof payload.privacyNoticeUrl === "string" ? payload.privacyNoticeUrl : "";
        let validPrivacyUrl = false;
        try { validPrivacyUrl = new URL(privacyUrl).protocol === "https:"; } catch { /* Missing or malformed privacy notice blocks delivery. */ }
        if (!content.trim() || Buffer.byteLength(content, "utf8") > 60_000 || !/^[0-9a-f]{64}$/.test(digest)
          || digest !== expectedDigest || !Number.isFinite(acceptedAt) || !version || !validPrivacyUrl) {
          const { error: stateError } = await client.rpc("club_fail_notification_intent", {
            p_id: row.id, p_code: "madhouse_join_agreement_snapshot_invalid",
            p_message: "The accepted membership agreement could not be verified for delivery.",
            p_retry_at: null, p_terminal_state: "unavailable",
          });
          if (stateError) stateUpdateFailures++;
          unavailable++;
          return;
        }
        if (process.env.R12_MADHOUSE_HEALTH_DOCUMENT_EMAIL_ENABLED === "true") {
          if (!healthDocumentPasswordReady()) throw new Error("madhouse_health_document_password_key_unavailable");
          const { data: intent, error: intentError } = await client.from("club_member_notification_intents").select("organisation_id,user_id,join_request_id").eq("id", row.id).maybeSingle();
          if (intentError) throw new Error("madhouse_health_document_context_unavailable");
          const orgId = typeof intent?.organisation_id === "string" ? intent.organisation_id : "";
          const userId = typeof intent?.user_id === "string" ? intent.user_id : "";
          const requestId = typeof intent?.join_request_id === "string" ? intent.join_request_id : "";
          const [policyResult, recordResult] = await Promise.all([
            client.from("club_madhouse_health_processing_policy").select("encrypted_email_delivery_enabled,encrypted_answer_storage_enabled").eq("organisation_id", orgId).maybeSingle(),
            client.from("club_madhouse_health_screening_records").select("id,screening_version_id,declaration_version_id,answers_stored,answers_ciphertext,answers_iv,answers_tag,completed_at").eq("organisation_id", orgId).eq("user_id", userId).eq("join_request_id", requestId).maybeSingle(),
          ]);
          if (policyResult.error || recordResult.error) throw new Error("madhouse_health_document_context_unavailable");
          const policy = policyResult.data;
          const record = recordResult.data;
          if (policy?.encrypted_email_delivery_enabled === true && policy.encrypted_answer_storage_enabled === true && record) {
            const [{ data: screeningVersion }, { data: declarationVersion }] = await Promise.all([
              client.from("club_madhouse_health_screening_versions").select("version,title,questions").eq("id", record.screening_version_id).eq("organisation_id", orgId).maybeSingle(),
              client.from("club_join_health_declaration_versions").select("version,title,body").eq("id", record.declaration_version_id).eq("organisation_id", orgId).maybeSingle(),
            ]);
            try {
              if (record.answers_stored === true && !healthAnswerEncryptionReady()) throw new Error("health_decryption_key_unavailable");
              const answers = record.answers_stored === true
                ? decryptReadinessAnswers({ userId, version: String(screeningVersion?.version ?? ""), ciphertext: String(record.answers_ciphertext), iv: String(record.answers_iv), tag: String(record.answers_tag) }) : undefined;
              const pdfs = await createMadhouseHealthPdfs({ name: String(payload.name ?? "Member"), email: row.target_email, completedAt: String(record.completed_at),
                screeningTitle: String(screeningVersion?.title ?? "Exercise readiness screening"), screeningVersion: String(screeningVersion?.version ?? ""), questions: Array.isArray(screeningVersion?.questions) ? screeningVersion.questions as Array<{ key: string; text: string }> : [], answers, privateScreening: record.answers_stored !== true,
                declarationTitle: String(declarationVersion?.title ?? "Health and Safety Declaration"), declarationVersion: String(declarationVersion?.version ?? ""), declarationBody: String(declarationVersion?.body ?? ""),
                termsVersion: version, termsContent: content, termsAcceptedAt: new Date(acceptedAt).toISOString() }, deriveMadhouseHealthPdfPassword(userId, String(record.id)));
              attachments = pdfs.map(pdf => ({ filename: pdf.filename, contentType: "application/pdf" as const, content: pdf.content }));
              const logs = pdfs.map(pdf => ({ organisation_id: orgId, user_id: userId, screening_record_id: record.id, document_kind: pdf.filename.startsWith("Completed Exercise Readiness") ? "parq" : pdf.filename.startsWith("Health and") ? "health_declaration" : "membership_terms", action: "email_attachment" }));
              const { error: auditError } = await client.from("club_madhouse_health_document_access_log").insert(logs);
              if (auditError) throw auditError;
            } catch {
              throw new Error("madhouse_health_documents_unavailable");
            }
          }
        }
      }
      if (row.template_key === "madhouse_member_invitation") {
        const rejectInvitation = async (code: string, terminalState: "failed" | "unavailable" = "failed") => {
          const { error: stateError } = await client.rpc("club_fail_notification_intent", {
            p_id: row.id, p_code: code, p_message: "The member invitation could not be prepared safely.", p_retry_at: null, p_terminal_state: terminalState,
          });
          if (stateError) stateUpdateFailures++;
        };
        if (!invitationDeliveryEnabled || !invitationSecret) {
          await rejectInvitation("member_invitation_delivery_disabled", "unavailable");
          unavailable++;
          return;
        }
        const invitationId = typeof payload.invitationId === "string" ? payload.invitationId : "";
        const { data: context, error: contextError } = await client.rpc("club_get_madhouse_member_activation_delivery_context", { p_invitation_id: invitationId });
        const details = context && typeof context === "object" ? context as Record<string, unknown> : {};
        const tokenHash = typeof details.token_hash === "string" ? details.token_hash : "";
        const expiresAt = typeof details.expires_at === "string" ? Date.parse(details.expires_at) : NaN;
        const recipientEmail = typeof details.recipient_email === "string" ? details.recipient_email : "";
        if (contextError || !invitationId || !tokenHash || !Number.isFinite(expiresAt) || expiresAt <= Date.now()
          || recipientEmail.trim().toLowerCase() !== row.target_email.trim().toLowerCase()
          || (invitationMode.acceptanceOnly && (!details.acceptance_test || !isMadhouseAcceptanceRecipient(recipientEmail)))
          || !verifyMemberInvitationToken(invitationId, invitationSecret, tokenHash)) {
          await rejectInvitation("member_invitation_context_unavailable");
          failed++;
          return;
        }
        const token = deriveMemberInvitationToken(invitationId, invitationSecret);
        payload = {
          ...payload,
          name: typeof details.name === "string" ? details.name : "there",
          organisationName: typeof details.organisation_name === "string" ? details.organisation_name : "Madhouse Gym",
          maskedEmail: maskInvitationEmail(recipientEmail),
          activationUrl: memberInvitationUrl(notificationConfig().appBaseUrl, invitationId, token),
        };
      }
      if (row.template_key === "madhouse_join_welcome" && process.env.MADHOUSE_TEMP_KEYBOX_CODE?.trim()) {
        const { data: intent, error: intentError } = await client.from("club_member_notification_intents")
          .select("organisation_id,join_request_id").eq("id", row.id)
          .eq("organisation_id", MADHOUSE_PRODUCTION_ORGANISATION_ID).maybeSingle();
        if (!intentError && typeof intent?.join_request_id === "string") {
          const { data: joinRequest, error: joinError } = await client.from("club_membership_join_requests")
            .select("location_id").eq("id", intent.join_request_id)
            .eq("organisation_id", MADHOUSE_PRODUCTION_ORGANISATION_ID).maybeSingle();
          if (!joinError && typeof joinRequest?.location_id === "string") {
            const { data: venue, error: venueError } = await client.from("club_locations")
              .select("name").eq("id", joinRequest.location_id)
              .eq("organisation_id", MADHOUSE_PRODUCTION_ORGANISATION_ID).maybeSingle();
            if (!venueError && typeof venue?.name === "string" && venue.name.trim().toLocaleLowerCase("en-GB") === "rotherham") {
              payload = { ...payload, venueName: venue.name, temporaryKeyboxCode: process.env.MADHOUSE_TEMP_KEYBOX_CODE };
            }
          }
        }
      }
      const rendered = renderNotification({ templateKey: row.template_key, payload });
      const result = await deliverNotification({ id: row.id, recipientEmail: row.target_email, sender: rendered.sender, senderName: rendered.senderName, senderAddress: rendered.senderAddress, subject: rendered.subject, text: rendered.text, html: rendered.html, replyTo: rendered.replyTo, ...(attachments ? { attachments } : {}) });
      if (result.ok) {
        const { error: stateError } = await client.rpc("club_complete_notification_intent", { p_id: row.id, p_provider_reference: result.reference });
        if (stateError) { stateUpdateFailures++; console.error("[notifications] completion state could not be saved", { code: stateError.code }); }
        else sent++;
        return;
      }
      if (result.state === "unavailable") unavailable++; else failed++;
      const { error: stateError } = await client.rpc("club_fail_notification_intent", { p_id: row.id, p_code: result.code, p_message: result.message, p_retry_at: shouldRetry(row.attempts, result.retryable) ? new Date(Date.now() + retryDelaySeconds(row.attempts) * 1000).toISOString() : null, p_terminal_state: result.state });
      if (stateError) { stateUpdateFailures++; console.error("[notifications] failure state could not be saved", { code: stateError.code }); }
    };
    while (batches < limits.maxBatches && Date.now() - startedAt < limits.runtimeBudgetMs) {
      const remainingMs = limits.runtimeBudgetMs - (Date.now() - startedAt);
      const runtimeSafeBatchSize = Math.floor((remainingMs / limits.messageTimeoutMs) * limits.sendConcurrency);
      if (runtimeSafeBatchSize < 1) break;
      operation = "claim_intents";
      const includeMadhouseInvitations = invitationDeliveryEnabled && madhouseInvitationsClaimed < 250;
      const claimParameters = {
        p_limit: Math.min(includeMadhouseInvitations ? 25 : limits.batchSize, runtimeSafeBatchSize),
        p_worker_id: workerId(),
        p_include_member_activation: process.env.R12_MEMBER_ACTIVATION_EMAILS_ENABLED === "true",
        p_include_madhouse_member_invitations: includeMadhouseInvitations,
      };
      const includeExistingMemberPaymentSetup = process.env.R12_EXISTING_MEMBER_STRIPE_PAYMENT_EMAILS_ENABLED === "true";
      const { data: rows, error } = includeExistingMemberPaymentSetup
        ? await client.rpc("club_claim_notification_intents_for_worker", { ...claimParameters, p_include_existing_member_payment_setup: true })
        : await client.rpc("club_claim_notification_intents_for_worker", claimParameters);
      if (error) throw error;
      const batch = Array.isArray(rows) ? rows as Array<{ id: string; target_email: string; template_key: string; payload: Record<string, unknown> | null; attempts: number }> : [];
      if (!batch.length) break;
      batches++;
      claimed += batch.length;
      madhouseInvitationsClaimed += batch.filter(row => row.template_key === "madhouse_member_invitation").length;
      for (let offset = 0; offset < batch.length; offset += limits.sendConcurrency) {
        operation = "deliver_or_update_state";
        await Promise.all(batch.slice(offset, offset + limits.sendConcurrency).map(row => processRow({ ...row, template_key: row.template_key as NotificationTemplateKey })));
      }
    }
    const summary = { apparelSent, apparelSuppressed, apparelFailed, apparelBlocked: !apparelSenderReady, claimed, sent, unavailable, failed, stateUpdateFailures, batches, maxMessagesPerRun: limits.maxMessagesPerRun, runtimeBudgetMs: limits.runtimeBudgetMs };
    return NextResponse.json(stateUpdateFailures ? { ...summary, error: "Some notification delivery states could not be saved; review worker logs." } : summary, { status: stateUpdateFailures ? 500 : 200 });
  } catch (error) {
    const source = error as { code?: unknown; message?: unknown };
    const databaseConfigMissing = source instanceof Error && source.message === "Notification worker database configuration is missing";
    console.error("[notifications] worker failed", { code: typeof source.code === "string" ? source.code : "UNKNOWN", operation });
    return NextResponse.json({ error: databaseConfigMissing ? "Notification worker database configuration is missing" : "Notification worker failed; review protected server logs." }, { status: 500 });
  }
}

