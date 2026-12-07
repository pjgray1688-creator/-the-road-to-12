#!/usr/bin/env node
import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { readFile, writeFile, rename } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PROJECT = "cpfmddinellyohjcyefu";
const ORG = "59a3cef9-13ce-4ce3-b231-8011d3c678d4";
const BASE = (process.env.R12_ACCEPTANCE_BASE_URL ?? "").replace(/\/$/, "");
const SUPABASE = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
const STATE_PATH = process.env.R12_ACCEPTANCE_STATE_FILE ?? path.join(ROOT, ".madhouse-payment-acceptance.state.json");
const [command, scenario] = process.argv.slice(2);
const supported = new Set(["monthly", "term", "day-pass", "week-pass", "commerce", "existing-setup", "existing-obligation", "gocardless", "glow", "glow-failure"]);

function result(status, name, detail = "") {
  console.log(`${status}  ${name}${detail ? ` — ${detail}` : ""}`);
}
function requireValue(value, label) {
  if (!value) throw new Error(`Missing required configuration: ${label}`);
  return value;
}
function assertEnvironment({ needsFranchise = true, needsPss = false, allowGcCollections = false } = {}) {
  let supabaseUrl;
  let appUrl;
  try { supabaseUrl = new URL(SUPABASE); } catch { throw new Error("NEXT_PUBLIC_SUPABASE_URL must point to the pinned isolated project"); }
  try { appUrl = new URL(BASE); } catch { throw new Error("R12_ACCEPTANCE_BASE_URL must be the HTTPS Preview deployment receiving webhooks"); }
  if (supabaseUrl.protocol !== "https:" || supabaseUrl.hostname !== `${PROJECT}.supabase.co`) throw new Error(`Refusing Supabase URL; expected project ${PROJECT}`);
  if (appUrl.protocol !== "https:" || appUrl.hostname === "app.r12.live" || !appUrl.hostname.endsWith("vercel.app")) throw new Error("Refusing non-Preview or non-HTTPS app URL");
  if (process.env.R12_ACCEPTANCE_ORGANISATION_ID !== ORG) throw new Error(`Set R12_ACCEPTANCE_ORGANISATION_ID=${ORG}`);
  if (needsFranchise) {
    const franchiseKey = requireValue(process.env.STRIPE_FRANCHISE_SECRET_KEY, "STRIPE_FRANCHISE_SECRET_KEY");
    if (process.env.STRIPE_FRANCHISE_MODE !== "test" || !franchiseKey.startsWith("sk_test_") || franchiseKey.startsWith("sk_live_")) throw new Error("Franchise Stripe must be in test mode with an sk_test_ key");
    requireValue(process.env.STRIPE_FRANCHISE_WEBHOOK_SECRET?.startsWith("whsec_") ? process.env.STRIPE_FRANCHISE_WEBHOOK_SECRET : "", "test Stripe endpoint signing secret");
    requireValue(process.env.STRIPE_FRANCHISE_ACCOUNT_ID?.startsWith("acct_") ? process.env.STRIPE_FRANCHISE_ACCOUNT_ID : "", "Franchise test account ID");
  }
  if (needsPss) {
    const key = requireValue(process.env.STRIPE_PRODUCTS_SERVICES_SECRET_KEY, "STRIPE_PRODUCTS_SERVICES_SECRET_KEY");
    if (process.env.STRIPE_PRODUCTS_SERVICES_MODE !== "test" || !key.startsWith("sk_test_")) throw new Error("Products & Services Stripe must use test mode and an sk_test_ key");
    requireValue(process.env.STRIPE_PRODUCTS_SERVICES_WEBHOOK_SECRET?.startsWith("whsec_") ? process.env.STRIPE_PRODUCTS_SERVICES_WEBHOOK_SECRET : "", "Products & Services test webhook secret");
    requireValue(process.env.STRIPE_PRODUCTS_SERVICES_ACCOUNT_ID?.startsWith("acct_") ? process.env.STRIPE_PRODUCTS_SERVICES_ACCOUNT_ID : "", "Products & Services test account ID");
  }
  for (const [key, value] of Object.entries(process.env)) {
    if (/^STRIPE_.*(SECRET|KEY)$/i.test(key) && /^sk_live_/.test(value ?? "")) throw new Error(`Refusing live Stripe credential in ${key}`);
    if (/^GOCARDLESS_.*(TOKEN|KEY)$/i.test(key) && /^live_/.test(value ?? "")) throw new Error(`Refusing live GoCardless credential in ${key}`);
  }
  requireValue(process.env.SUPABASE_SERVICE_ROLE_KEY, "SUPABASE_SERVICE_ROLE_KEY from the pinned isolated project");
  requireValue(process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY, "NEXT_PUBLIC_SUPABASE_ANON_KEY from the pinned isolated project");
  if (!allowGcCollections && ["true", "1", "yes"].includes((process.env.R12_GOCARDLESS_COLLECTIONS_ENABLED ?? "").toLowerCase())) throw new Error("Keep GoCardless collection worker disabled during Stripe acceptance");
}
async function assertPinnedOrganisation() {
  const rows = await supabase(`/club_organisations?id=eq.${ORG}&select=id,slug,active`);
  if (rows.length !== 1 || rows[0].slug !== "madhouse-gym" || rows[0].active !== true) {
    throw new Error(`Pinned organisation ${ORG} is not the active Madhouse Gym tenant; refusing to run against a different tenant or accept a mocked scenario`);
  }
}

function supabaseHeaders(token = process.env.SUPABASE_SERVICE_ROLE_KEY) {
  return { apikey: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY, Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
}
async function supabase(pathname, init = {}, token) {
  const response = await fetch(`${SUPABASE}${pathname}`, { ...init, headers: { ...supabaseHeaders(token), ...init.headers } });
  const body = await response.text();
  let value;
  try { value = body ? JSON.parse(body) : null; } catch { value = body; }
  if (!response.ok) throw new Error(`Supabase ${init.method ?? "GET"} ${pathname} failed (${response.status}): ${JSON.stringify(value).slice(0, 450)}`);
  return value;
}
async function rpc(name, args, token) {
  return supabase(`/rest/v1/rpc/${name}`, { method: "POST", body: JSON.stringify(args) }, token);
}
async function stripe(pathname, init = {}, merchant = "franchise") {
  const key = merchant === "franchise" ? process.env.STRIPE_FRANCHISE_SECRET_KEY : process.env.STRIPE_PRODUCTS_SERVICES_SECRET_KEY;
  const response = await fetch(`https://api.stripe.com/v1${pathname}`, { ...init, headers: { Authorization: `Bearer ${key}`, ...(init.headers ?? {}) } });
  const body = await response.text();
  let value;
  try { value = body ? JSON.parse(body) : null; } catch { value = body; }
  if (!response.ok) throw new Error(`Stripe ${init.method ?? "GET"} ${pathname} failed (${response.status}): ${value?.error?.code ?? "provider_error"}`);
  return value;
}
async function loadState() {
  try { return JSON.parse(await readFile(STATE_PATH, "utf8")); } catch (error) { if (error?.code === "ENOENT") return {}; throw error; }
}
async function saveState(state) {
  const temporary = `${STATE_PATH}.${process.pid}.tmp`;
  await writeFile(temporary, JSON.stringify(state, null, 2), { mode: 0o600 });
  await rename(temporary, STATE_PATH);
}
function form(values) {
  const body = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) if (value !== undefined && value !== null) body.set(key, String(value));
  return body;
}
async function signIn(email, password) {
  const response = await fetch(`${SUPABASE}/auth/v1/token?grant_type=password`, {
    method: "POST", headers: { apikey: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY, "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  const value = await response.json();
  if (!response.ok) throw new Error(`Synthetic member sign-in failed (${response.status})`);
  return value.access_token;
}
async function managerToken() {
  const email = requireValue(process.env.R12_ACCEPTANCE_MANAGER_EMAIL, "isolated Madhouse test manager email");
  const password = requireValue(process.env.R12_ACCEPTANCE_MANAGER_PASSWORD, "isolated Madhouse test manager password");
  if (!email.endsWith("@example.test")) throw new Error("Acceptance manager must be a disposable @example.test identity");
  return signIn(email, password);
}
function tokenSubject(token) {
  try { return JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8")).sub; }
  catch { throw new Error("Test manager token has no verifiable subject"); }
}
async function existingFlowStart(kind) {
  const state = await loadState();
  const key = `existing:${kind}`;
  if (state[key]?.sessionId) {
    result("PASS", `${kind} Stripe fixture resumed`, `flow ${state[key].flowId}`);
    console.log(`Resume: npm run acceptance:madhouse -- --resume ${kind}`);
    console.log(`Hosted Checkout: ${state[key].checkoutUrl}`);
    return;
  }
  const manager = await managerToken();
  process.env.R12_EXISTING_MEMBER_STRIPE_PAYMENTS_ENABLED = "true";
  const membershipId = requireValue(process.env.R12_ACCEPTANCE_EXISTING_MEMBERSHIP_ID, "isolated existing active membership UUID");
  const customerId = requireValue(process.env.R12_ACCEPTANCE_EXISTING_CUSTOMER_ID, "isolated existing Madhouse customer UUID");
  const fixture = state[key] ?? { keyId: randomUUID(), membershipId, customerId, kind };
  if (fixture.membershipId !== membershipId || fixture.customerId !== customerId) throw new Error("Saved acceptance state points to a different existing member; use a separate state file");
  state[key] = fixture; await saveState(state);
  const keyId = fixture.keyId;
  let staged;
  if (kind === "existing-setup") {
    staged = await rpc("club_prepare_existing_member_stripe_card_setup", { p_organisation_id: ORG, p_membership_id: membershipId, p_customer_id: customerId, p_idempotency_key: `acceptance:${keyId}` }, manager);
  } else {
    const obligationId = requireValue(process.env.R12_ACCEPTANCE_DUE_OBLIGATION_ID, "isolated due/failed obligation UUID with stopped provider collection");
    const evidence = requireValue(process.env.R12_ACCEPTANCE_COLLECTION_CLEAR_EVIDENCE, "operator-confirmed isolated test collection stop/cutoff evidence");
    staged = await rpc("club_prepare_existing_member_obligation_checkout", { p_organisation_id: ORG, p_membership_id: membershipId, p_customer_id: customerId, p_obligation_id: obligationId, p_collection_clear_evidence: evidence, p_idempotency_key: `acceptance:${keyId}` }, manager);
  }
  const flow = staged && typeof staged === "object" ? staged : {};
  if (!flow.flow_id || !Number.isSafeInteger(Number(flow.amount_minor)) || String(flow.currency).toUpperCase() !== "GBP") throw new Error(`${kind} could not stage an exact GBP flow using the existing application RPC`);
  const { createExistingMemberStripeCustomer, createExistingMemberStripeSetupSession, createExistingMembershipObligationCheckout } = await import("../lib/stripe-join-provider.ts");
  let stripeCustomerId = flow.stripe_customer_id ?? null;
  if (kind === "existing-setup" && !stripeCustomerId) {
    const profile = (await supabase(`/club_customers?id=eq.${encodeURIComponent(customerId)}&organisation_id=eq.${ORG}&select=email,display_name`))[0];
    if (!profile?.email) throw new Error("Existing member fixture needs a verified email for Stripe customer creation");
    const createdCustomer = await createExistingMemberStripeCustomer({ customerId, displayName: profile.display_name ?? "Acceptance Member", email: profile.email });
    stripeCustomerId = createdCustomer.id;
    const linked = await rpc("club_link_verified_stripe_customer", { p_actor_user_id: tokenSubject(manager), p_organisation_id: ORG, p_account_key: "madhouse_franchise", p_provider_customer_reference: stripeCustomerId, p_customer_id: customerId, p_match_basis: "corroborated_identity", p_reason: "Synthetic isolated payment acceptance profile created from this verified member record." }, process.env.SUPABASE_SERVICE_ROLE_KEY);
    if (!linked || linked.error) throw new Error("New Stripe test customer could not be linked to this member using the application identity-verification RPC");
  }
  const due = typeof flow.next_due_at === "string" ? flow.next_due_at : "";
  const frequency = flow.frequency;
  const created = kind === "existing-setup"
    ? await createExistingMemberStripeSetupSession({ setupId: flow.flow_id, memberId: customerId, membershipId, stripeCustomerId, amountMinor: Number(flow.amount_minor), currency: "GBP", frequency, nextDueAt: due, successUrl: `${BASE}/club/payment-setup/complete?flow=${flow.flow_id}`, cancelUrl: `${BASE}/club/payment-setup/cancelled?flow=${flow.flow_id}` })
    : await createExistingMembershipObligationCheckout({ checkoutId: flow.flow_id, memberId: customerId, membershipId, obligationId: process.env.R12_ACCEPTANCE_DUE_OBLIGATION_ID, stripeCustomerId, customerEmail: flow.customer_email ?? null, amountMinor: Number(flow.amount_minor), currency: "GBP", description: "Madhouse membership payment", successUrl: `${BASE}/club/payment-setup/complete?flow=${flow.flow_id}`, cancelUrl: `${BASE}/club/payment-setup/cancelled?flow=${flow.flow_id}` });
  if (!created.id || !created.url) throw new Error("Existing-member Stripe provider helper returned no hosted Checkout session");
  const cfg = process.env.STRIPE_FRANCHISE_ACCOUNT_ID;
  const stored = await rpc("club_store_existing_member_stripe_resource", { p_flow_id: flow.flow_id, p_stripe_account_id: cfg, p_checkout_session_id: created.id, p_checkout_url: created.url, p_customer_id: stripeCustomerId ?? created.customer ?? null, p_setup_intent_id: created.setup_intent ?? null, p_payment_intent_id: created.payment_intent ?? null }, process.env.SUPABASE_SERVICE_ROLE_KEY);
  if (!stored?.stored) throw new Error("Existing-member Stripe resource could not be stored by the existing service-role RPC");
  state[key] = { ...fixture, kind, flowId: flow.flow_id, sessionId: created.id, checkoutUrl: created.url, amountMinor: Number(flow.amount_minor), frequency, nextDueAt: due, membershipId, customerId, obligationId: process.env.R12_ACCEPTANCE_DUE_OBLIGATION_ID ?? null };
  await saveState(state);
  result("PASS", `${kind} application flow and Stripe test Checkout created`, `flow ${flow.flow_id}; amount ${flow.amount_minor} GBP pence`);
  console.log(`BLOCKED  Complete this hosted Stripe test Checkout in the browser, then resume: ${created.url}`);
}
async function startExistingMemberSetup() { return existingFlowStart("existing-setup"); }
async function startExistingMemberObligation() { return existingFlowStart("existing-obligation"); }
async function resumeExistingMemberSetup() { return resumeExistingFlow("existing-setup"); }
async function resumeExistingMemberObligation() { return resumeExistingFlow("existing-obligation"); }
async function resumeExistingFlow(kind) {
  process.env.R12_EXISTING_MEMBER_STRIPE_PAYMENTS_ENABLED = "true";
  const state = await loadState(); const item = state[`existing:${kind}`];
  if (!item?.sessionId) throw new Error(`No ${kind} flow; run --start ${kind}`);
  const session = await stripe(`/checkout/sessions/${encodeURIComponent(item.sessionId)}`);
  if (session.status !== "complete" || (kind === "existing-setup" ? session.mode !== "setup" : session.payment_status !== "paid")) {
    result("BLOCKED", `${kind} hosted authorisation/payment incomplete`, `status=${session.status}, payment=${session.payment_status}`); console.log(item.checkoutUrl); return;
  }
  const eventsPath = kind === "existing-setup" ? "/events?types%5B%5D=setup_intent.succeeded&limit=100" : "/events?types%5B%5D=checkout.session.completed&limit=100";
  const events = await stripe(eventsPath);
  const event = events.data?.find(row => kind === "existing-setup"
    ? row.data?.object?.id === (typeof session.setup_intent === "string" ? session.setup_intent : session.setup_intent?.id)
    : row.data?.object?.id === session.id);
  if (!event) throw new Error(`Stripe test account has no confirmation event for ${kind}`);
  const delivered = await postStripeWebhook(event);
  if (!delivered.ok) throw new Error(`Existing-member signed webhook returned HTTP ${delivered.status}`);
  const flow = (await supabase(`/club_existing_member_payment_flows?id=eq.${encodeURIComponent(item.flowId)}&organisation_id=eq.${ORG}&select=id,state,amount_minor,currency,frequency,next_due_at,stripe_customer_id,stripe_payment_method_id,stripe_subscription_id,obligation_id`))[0];
  if (!flow) throw new Error("Existing-member flow missing from the pinned organisation");
  if (kind === "existing-obligation") {
    if (flow.state !== "paid" || flow.obligation_id !== item.obligationId) throw new Error(`One-off obligation has not reconciled as paid (state ${flow.state})`);
    const payments = await supabase(`/club_membership_billing_payments?obligation_id=eq.${encodeURIComponent(item.obligationId)}&organisation_id=eq.${ORG}&select=id,amount_minor,currency,provider_reference`);
    if (payments.length !== 1 || Number(payments[0].amount_minor) !== item.amountMinor || payments[0].currency !== "GBP") throw new Error("Obligation ledger does not contain exactly one authoritative matching payment");
  } else {
    if (flow.state !== "method_authorized" || !flow.stripe_payment_method_id || flow.frequency !== item.frequency || flow.next_due_at !== item.nextDueAt) throw new Error("Signed SetupIntent did not authorise the unchanged membership terms");
    result("PASS", "Existing-member card authorisation verified; price/cadence/next due preserved", `flow ${item.flowId}`);
    const manager = await managerToken();
    const stopEvidence = requireValue(process.env.R12_ACCEPTANCE_COLLECTION_STOP_EVIDENCE, "operator-confirmed existing provider stop/cutoff evidence");
    const activation = await rpc("club_prepare_existing_member_stripe_subscription_activation", { p_organisation_id: ORG, p_flow_id: item.flowId, p_collection_stop_evidence: stopEvidence }, manager);
    if (!activation?.flow_id) throw new Error("Recurring activation RPC rejected the handover; verify old provider cutoff and due obligations");
    const { createExistingMemberStripeSubscription } = await import("../lib/stripe-join-provider.ts");
    const sub = await createExistingMemberStripeSubscription({ setupId: item.flowId, memberId: item.customerId, membershipId: item.membershipId, stripeCustomerId: activation.stripe_customer_id, paymentMethodId: activation.stripe_payment_method_id, amountMinor: Number(activation.amount_minor), currency: activation.currency, frequency: activation.frequency, nextDueAt: activation.next_due_at });
    const saved = await rpc("club_store_existing_member_stripe_resource", { p_flow_id: item.flowId, p_stripe_account_id: process.env.STRIPE_FRANCHISE_ACCOUNT_ID, p_checkout_session_id: activation.stripe_checkout_session_id, p_checkout_url: activation.checkout_url, p_customer_id: sub.customer, p_subscription_id: sub.id }, process.env.SUPABASE_SERVICE_ROLE_KEY);
    if (!saved?.stored) throw new Error("Stripe subscription created but existing-member flow failed to persist it; stop and inspect before retry");
    item.subscriptionId = sub.id; await saveState(state);
    const subscriptionEvents = await stripe("/events?types%5B%5D=customer.subscription.created&limit=100");
    const subscriptionEvent = subscriptionEvents.data?.find(row => row.data?.object?.id === sub.id);
    if (!subscriptionEvent) { result("BLOCKED", "Stripe subscription exists; signed activation event not yet visible", sub.id); return; }
    const eventResponse = await postStripeWebhook(subscriptionEvent);
    if (!eventResponse.ok) throw new Error(`Recurring activation webhook returned HTTP ${eventResponse.status}`);
    const updated = (await supabase(`/club_existing_member_payment_flows?id=eq.${encodeURIComponent(item.flowId)}&organisation_id=eq.${ORG}&select=state,stripe_subscription_id,amount_minor,currency,frequency,next_due_at`))[0];
    const arrangements = await supabase(`/club_membership_billing_arrangements?membership_id=eq.${encodeURIComponent(item.membershipId)}&organisation_id=eq.${ORG}&select=amount_minor,currency,frequency,next_due_at,provider_type,provider_subscription_reference,provider_authority_state,collection_status`);
    if (updated?.state !== "active" || updated.stripe_subscription_id !== sub.id || arrangements.length !== 1
      || Number(arrangements[0].amount_minor) !== item.amountMinor || arrangements[0].currency !== "GBP"
      || arrangements[0].frequency !== item.frequency || arrangements[0].next_due_at !== item.nextDueAt
      || arrangements[0].provider_type !== "stripe" || arrangements[0].provider_subscription_reference !== sub.id
      || arrangements[0].provider_authority_state !== "active" || arrangements[0].collection_status !== "ready") throw new Error("Signed recurring activation failed to preserve billing terms or activate exactly one arrangement");
    const duplicate = await postStripeWebhook(subscriptionEvent);
    if (!duplicate.ok) throw new Error(`Recurring activation event replay returned HTTP ${duplicate.status}`);
    result("PASS", "Existing-member recurring Stripe activation, preserved terms and event replay", `subscription ${sub.id}; next due ${item.nextDueAt}`);
  }
}
async function reconcileGoCardlessSandbox() {
  assertEnvironment({ needsFranchise: false, allowGcCollections: true });
  const { readGoCardlessAccountConfig, retrieveGoCardlessAccountResources } = await import("../lib/gocardless-account-reconciliation.ts");
  const snapshots = [];
  for (const account of ["carlton", "rotherham"]) {
    const config = readGoCardlessAccountConfig(account);
    if (config.environment !== "sandbox" || !config.baseUrl.startsWith("https://api-sandbox.gocardless.com")) throw new Error(`Refusing ${account} GoCardless account outside sandbox`);
    const snapshot = await retrieveGoCardlessAccountResources(account);
    snapshots.push(snapshot);
  }
  const arrangements = await supabase(`/club_membership_billing_arrangements?organisation_id=eq.${ORG}&provider_type=eq.gocardless&select=id,customer_id,membership_id,provider_account_key,provider_customer_reference,provider_subscription_reference,provider_plan_reference,amount_minor,currency,frequency,next_due_at,state,provider_authority_state,collection_status,collection_control`);
  if (!arrangements.length) { result("BLOCKED", "GoCardless existing arrangement reconciliation", "No linked arrangement fixture exists in the pinned tenant; no reconciliation scenario was executed."); return; }
  let checked = 0;
  for (const row of arrangements) {
    const snapshot = snapshots.find(item => item.account === row.provider_account_key);
    if (!snapshot) throw new Error(`Arrangement ${row.id} has an unknown account key`);
    const subscriptions = snapshot.resources.subscriptions ?? [];
    const mandate = (snapshot.resources.mandates ?? []).find(resource => resource.id === row.provider_subscription_reference);
    if (!mandate || mandate.status !== "active") throw new Error(`Existing arrangement ${row.id} does not have an active mandate in its linked sandbox account`);
    if (!snapshot.resources.customers.some(customer => customer.id === mandate.customerId)) throw new Error(`Existing arrangement ${row.id} mandate customer is absent from its sandbox account`);
    const subscription = subscriptions.find(resource => resource.mandateId === mandate.id);
    if (row.provider_plan_reference && (!subscription || subscription.status !== "active")) throw new Error(`Existing arrangement ${row.id} has no active sandbox subscription matching its linked plan`);
    if (row.provider_customer_reference && mandate.customerId && row.provider_customer_reference !== mandate.customerId) throw new Error(`Arrangement ${row.id} customer ownership conflicts with provider evidence`);
    if (subscription && (Number(row.amount_minor) !== Number(subscription.amountMinor) || String(row.currency).toUpperCase() !== String(subscription.currency).toUpperCase())) throw new Error(`Arrangement ${row.id} amount/currency differs from provider evidence`);
    if (subscription && row.next_due_at && subscription.nextDueAt && new Date(row.next_due_at).toISOString().slice(0, 10) !== subscription.nextDueAt) throw new Error(`Arrangement ${row.id} next due date conflicts with sandbox subscription schedule`);
    if (row.state === "active" && (row.provider_authority_state !== "active" || !["ready", "pending", "blocked", "action_required"].includes(row.collection_status))) throw new Error(`Existing arrangement ${row.id} has inconsistent verified mandate state`);
    if (row.collection_control === "external" && row.collection_status !== "blocked") throw new Error(`Legacy externally managed arrangement ${row.id} is not blocked from duplicate collection`);
    checked++;
  }
  result("PASS", "GoCardless sandbox account reads and existing arrangement reconciliation", `both sandbox accounts read; ${checked}/${arrangements.length} linked arrangements verified`);
  const workerSecret = process.env.R12_BILLING_WORKER_SECRET ?? process.env.CRON_SECRET;
  if (!workerSecret) { result("BLOCKED", "GoCardless collection worker and retries", "Preview worker secret is not configured; read-only account reconciliation completed."); return; }
  const previewEnabled = requireValue(process.env.R12_ACCEPTANCE_PREVIEW_COLLECTIONS_ENABLED, "declared GoCardless collection flag from the isolated Preview configuration");
  if (previewEnabled === "false") {
    const before = await supabase(`/club_membership_billing_obligations?organisation_id=eq.${ORG}&provider_type=eq.gocardless&state=in.(due,failed,grace,overdue,retry_scheduled)&select=id,state,provider_payment_reference`);
    const response = await fetch(`${BASE}/api/internal/membership-billing-worker`, { headers: { Authorization: `Bearer ${workerSecret}` } });
    const summary = await response.json().catch(() => null);
    if (!response.ok || summary?.enabled !== false || summary?.created !== 0 || summary?.claimed !== 0) throw new Error("Disabled GoCardless worker did not safely report zero collections");
    const after = await supabase(`/club_membership_billing_obligations?organisation_id=eq.${ORG}&state=in.(due,failed,grace,overdue,retry_scheduled)&select=id,state,provider_payment_reference`);
    if (JSON.stringify(before) !== JSON.stringify(after)) throw new Error("Disabled GoCardless worker changed a collection obligation");
    result("PASS", "GoCardless disabled collection safeguard", "Preview worker returned disabled with zero claims/collections; obligation queue unchanged.");
    return;
  }
  if (previewEnabled !== "true") throw new Error("R12_ACCEPTANCE_PREVIEW_COLLECTIONS_ENABLED must be exactly true or false");
  if (process.env.R12_ACCEPTANCE_ALLOW_GOCARDLESS_SANDBOX_COLLECTIONS !== "true") {
    result("BLOCKED", "GoCardless sandbox collection and retries", "Preview collections are enabled; set R12_ACCEPTANCE_ALLOW_GOCARDLESS_SANDBOX_COLLECTIONS=true only after confirming its due queue contains the isolated acceptance fixture."); return;
  }
  if (!checked) { result("BLOCKED", "GoCardless sandbox collection and retries", "No linked sandbox arrangement is present to collect."); return; }
  const fixtureObligationId = requireValue(process.env.R12_ACCEPTANCE_GOCARDLESS_OBLIGATION_ID, "isolated GoCardless sandbox obligation UUID");
  const targetPath = `/club_membership_billing_obligations?id=eq.${encodeURIComponent(fixtureObligationId)}&organisation_id=eq.${ORG}&provider_type=eq.gocardless&select=id,state,arrangement_id,provider_payment_reference,amount_minor,currency,provider_account_key,next_due_at`;
  let persisted = (await supabase(targetPath))[0];
  if (!persisted) throw new Error("Configured GoCardless sandbox obligation does not exist in the pinned organisation");
  const due = await supabase(`/club_membership_billing_obligations?organisation_id=eq.${ORG}&provider_type=eq.gocardless&state=in.(upcoming,due,failed,grace,overdue,retry_scheduled)&select=id,arrangement_id,amount_minor,currency,provider_account_key,next_due_at,state`);
  let collected = null;
  if (!persisted.provider_payment_reference) {
    if (due.length !== 1 || due[0].id !== fixtureObligationId || !["due", "upcoming"].includes(persisted.state)) throw new Error("Refusing bulk GoCardless worker execution unless exactly the configured due obligation is collectible");
    const dueArrangement = arrangements.find(row => row.id === persisted.arrangement_id);
    if (!dueArrangement || dueArrangement.collection_control === "external" || dueArrangement.provider_authority_state !== "active" || dueArrangement.collection_status !== "ready") throw new Error("Configured GoCardless obligation is not on one active, internally controlled verified mandate");
    const handovers = await supabase(`/club_membership_collection_handovers?organisation_id=eq.${ORG}&select=confirmed_external_cutoff_at,emergency_suspended_at`);
    if (handovers.length !== 1 || !handovers[0].confirmed_external_cutoff_at) throw new Error("Refusing GoCardless collection without the verified legacy billing cutoff record");
    if (Date.parse(persisted.next_due_at) <= Date.parse(handovers[0].confirmed_external_cutoff_at)) throw new Error("GoCardless collection is at or before its legacy billing cutoff");
    if (handovers[0].emergency_suspended_at) throw new Error("GoCardless collection is blocked by the legacy billing emergency suspension");
    const collectedResponse = await fetch(`${BASE}/api/internal/membership-billing-worker`, { headers: { Authorization: `Bearer ${workerSecret}` } });
    collected = await collectedResponse.json().catch(() => null);
    if (!collectedResponse.ok || collected?.claimed !== 1 || collected?.created !== 1) throw new Error("Sandbox worker did not create exactly one provider payment for the isolated due fixture");
    persisted = (await supabase(targetPath))[0];
  } else {
    result("PASS", "Resuming persisted GoCardless sandbox collection", `obligation ${fixtureObligationId}; no second collection requested`);
  }
  if (!persisted?.provider_payment_reference?.startsWith("PM") || !Number.isSafeInteger(Number(persisted.amount_minor)) || Number(persisted.amount_minor) <= 0 || persisted.currency !== "GBP") throw new Error("GoCardless test collection was not persisted against the exact obligation terms");
  const paymentSnapshot = await retrieveGoCardlessAccountResources(persisted.provider_account_key);
  let providerPayment = (paymentSnapshot.resources.payments ?? []).find(payment => payment.id === persisted.provider_payment_reference);
  if (!providerPayment || Number(providerPayment.amountMinor) !== Number(persisted.amount_minor) || providerPayment.currency !== persisted.currency) throw new Error("GoCardless sandbox API does not confirm the persisted payment amount and currency");
  result("PASS", "GoCardless sandbox collection scheduled and persisted", `payment ${persisted.provider_payment_reference}; ${collected ? `worker claimed/created ${collected.claimed}/${collected.created}` : "resumed without another collection"}`);
  const config = readGoCardlessAccountConfig(persisted.provider_account_key);
  if (providerPayment.status !== "failed") {
    const simulation = await fetch(`${config.baseUrl}/scenario_simulators/payment_failed/actions/run`, {
      method: "POST", headers: { Authorization: `Bearer ${config.token}`, "Content-Type": "application/json", "GoCardless-Version": "2015-07-06" },
      body: JSON.stringify({ data: { links: { resource: persisted.provider_payment_reference } } }),
    });
    if (!simulation.ok) throw new Error(`GoCardless sandbox rejected the payment_failed scenario simulator (HTTP ${simulation.status})`);
  }
  const deadline = Date.now() + 60_000;
  let reconciled;
  while (Date.now() < deadline) {
    const snapshot = await retrieveGoCardlessAccountResources(persisted.provider_account_key);
    providerPayment = (snapshot.resources.payments ?? []).find(payment => payment.id === persisted.provider_payment_reference);
    reconciled = (await supabase(`/club_membership_billing_obligations?id=eq.${encodeURIComponent(fixtureObligationId)}&organisation_id=eq.${ORG}&select=id,state,provider_status,provider_retry_expected,provider_payment_reference`))[0];
    if (providerPayment?.status === "failed" && reconciled?.provider_status === "failed") break;
    await new Promise(resolve => setTimeout(resolve, 2000));
  }
  if (providerPayment?.status !== "failed") throw new Error("GoCardless provider did not complete its sandbox payment_failed simulator");
  if (reconciled?.provider_status !== "failed") { result("BLOCKED", "GoCardless failure webhook reconciliation", `Provider confirms ${persisted.provider_payment_reference} failed, but the isolated Preview did not reconcile it within 60 seconds.`); return; }
  if (!["grace", "retry_scheduled"].includes(reconciled.state) || reconciled.provider_payment_reference !== persisted.provider_payment_reference) throw new Error("GoCardless failed collection did not enter the expected recoverable obligation state");
  const paymentLedger = await supabase(`/club_membership_billing_payments?organisation_id=eq.${ORG}&obligation_id=eq.${encodeURIComponent(fixtureObligationId)}&select=id`);
  if (paymentLedger.length) throw new Error("Failed GoCardless collection was incorrectly reconciled as revenue");
  result("PASS", "GoCardless sandbox payment failure and retry eligibility", `provider status failed; obligation=${reconciled.state}; retry_expected=${reconciled.provider_retry_expected}`);
}
async function startGlowPurchase() {
  assertEnvironment({ needsFranchise: false, needsPss: true });
  if (process.env.R12_GLOW_ZONE_ORGANISATION_ID !== ORG) throw new Error(`Set R12_GLOW_ZONE_ORGANISATION_ID=${ORG} in the isolated Preview`);
  const state = await loadState();
  const key = "glow";
  if (state[key]?.sessionId) {
    result("PASS", "Glow Zone checkout fixture resumed", `purchase ${state[key].purchaseId}; no duplicate fixture created`);
    console.log(`Resume: npm run acceptance:madhouse -- --resume glow`);
    console.log(`Hosted Checkout: ${state[key].checkoutUrl}`);
    return;
  }
  const account = await stripe("/account", {}, "products-services");
  if (account.id !== process.env.STRIPE_PRODUCTS_SERVICES_ACCOUNT_ID || account.livemode) throw new Error("Glow Zone checkout requires the configured Products & Services Stripe test account");
  const runId = state[key]?.runId ?? randomUUID();
  const fixture = state[key] ?? { runId, email: `r12-acceptance+glow-${runId}@example.test`, createdAt: new Date().toISOString() };
  state[key] = fixture; await saveState(state);
  let password = `${randomUUID()}!aA9`;
  if (!fixture.userId) {
    const user = await supabase("/auth/v1/admin/users", { method: "POST", body: JSON.stringify({ email: fixture.email, password, email_confirm: true, user_metadata: { first_name: "Glow", last_name: "Acceptance", phone: "+447700900125" } }) });
    fixture.userId = user.id; await saveState(state);
  } else {
    await supabase(`/auth/v1/admin/users/${encodeURIComponent(fixture.userId)}`, { method: "PUT", body: JSON.stringify({ password }) });
  }
  const access = await signIn(fixture.email, password);
  await rpc("club_glow_ensure_customer_secure", { p_organisation_id: ORG }, access);
  const customer = (await supabase(`/club_customers?organisation_id=eq.${ORG}&user_id=eq.${encodeURIComponent(fixture.userId)}&select=id,first_name,last_name,email,phone`))[0];
  if (!customer?.id || !customer.first_name || !customer.last_name || !customer.phone) throw new Error("Synthetic Glow customer details were not created through the application customer RPC");
  const manager = await managerToken();
  const verified = await rpc("club_glow_record_age_confirmation", { p_organisation_id: ORG, p_user_id: fixture.userId, p_is_adult: true, p_method: "visual_id_check" }, manager);
  if (verified?.status !== "verified") throw new Error("Test manager could not verify the synthetic adult fixture using the existing Carlton age-verification capability");
  const items = [{ id: "standard-30", quantity: 1 }];
  const idem = `madhouse-glow-acceptance:${fixture.runId}`;
  const prepared = await rpc("club_glow_prepare_stripe_purchase", { p_organisation_id: ORG, p_items: items, p_idempotency_key: idem }, access);
  const replay = await rpc("club_glow_prepare_stripe_purchase", { p_organisation_id: ORG, p_items: items, p_idempotency_key: idem }, access);
  if (!prepared?.purchase_id || replay?.purchase_id !== prepared.purchase_id || Number(prepared.amount_minor) !== 1500 || Number(prepared.minutes) !== 30 || prepared.currency !== "GBP") throw new Error("Glow purchase preparation or idempotent replay did not return the authoritative standard 30-minute price");
  fixture.purchaseId = prepared.purchase_id; fixture.customerId = customer.id; fixture.amountMinor = 1500; fixture.minutes = 30; await saveState(state);
  const { stripeMerchantForCategory } = await import("../lib/stripe-routing-policy.ts");
  if (stripeMerchantForCategory("other_product_or_service") !== "madhouse_products_services") throw new Error("Glow Zone was not routed through the Products & Services merchant policy");
  const stripeCustomer = await stripe("/customers", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", "Idempotency-Key": `r12-glow-customer-${fixture.purchaseId}` }, body: form({ email: fixture.email, name: `${customer.first_name} ${customer.last_name}`, "metadata[r12_customer_id]": customer.id, "metadata[r12_user_id]": fixture.userId, "metadata[glow_purchase_id]": fixture.purchaseId, "metadata[merchant_entity]": "madhouse_products_services" }) }, "products-services");
  const checkout = await stripe("/checkout/sessions", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", "Idempotency-Key": `r12-glow-zone-${fixture.purchaseId}` }, body: form({ mode: "payment", success_url: `${BASE}/glow-zone/buy?payment=processing&purchase_id=${fixture.purchaseId}`, cancel_url: `${BASE}/glow-zone/buy?payment=cancelled&purchase_id=${fixture.purchaseId}`, expires_at: Math.floor(Date.now() / 1000) + 3600, customer: stripeCustomer.id, client_reference_id: fixture.purchaseId, "payment_method_types[0]": "card", "line_items[0][quantity]": 1, "line_items[0][price_data][currency]": "gbp", "line_items[0][price_data][unit_amount]": fixture.amountMinor, "line_items[0][price_data][product_data][name]": `${fixture.minutes} Glow Zone minutes`, "metadata[glow_purchase_id]": fixture.purchaseId, "metadata[merchant_entity]": "madhouse_products_services", "metadata[r12_user_id]": fixture.userId, "metadata[r12_customer_id]": customer.id, "payment_intent_data[metadata][glow_purchase_id]": fixture.purchaseId, "payment_intent_data[metadata][merchant_entity]": "madhouse_products_services", "payment_intent_data[metadata][r12_user_id]": fixture.userId, "payment_intent_data[metadata][r12_customer_id]": customer.id }) }, "products-services");
  if (!checkout.id || !checkout.url || checkout.mode !== "payment" || checkout.amount_total !== fixture.amountMinor || checkout.currency?.toUpperCase() !== "GBP") throw new Error("Stripe test Checkout differs from the verified Glow purchase amount");
  const stored = await rpc("club_glow_store_stripe_purchase_session", { p_purchase_id: fixture.purchaseId, p_account_id: process.env.STRIPE_PRODUCTS_SERVICES_ACCOUNT_ID, p_session_id: checkout.id, p_checkout_url: checkout.url, p_customer_id: stripeCustomer.id }, process.env.SUPABASE_SERVICE_ROLE_KEY);
  if (!stored?.stored) throw new Error("Glow Checkout session was not bound to the synthetic customer and merchant");
  fixture.sessionId = checkout.id; fixture.checkoutUrl = checkout.url; fixture.stripeCustomerId = stripeCustomer.id; await saveState(state);
  result("PASS", "Glow Zone customer, adult verification, authoritative package and Products & Services Checkout prepared", `purchase ${fixture.purchaseId}; £15.00; 30 minutes`);
  console.log("BLOCKED  Complete this hosted Stripe test Checkout in the browser, then resume:");
  console.log(`  ${checkout.url}`);
  console.log("  npm run acceptance:madhouse -- --resume glow");
}
async function resumeGlowPurchase() {
  assertEnvironment({ needsFranchise: false, needsPss: true });
  if (process.env.R12_GLOW_ZONE_ORGANISATION_ID !== ORG) throw new Error(`Set R12_GLOW_ZONE_ORGANISATION_ID=${ORG} in the isolated Preview`);
  const state = await loadState(); const item = state.glow;
  if (!item?.sessionId) throw new Error("No saved Glow Checkout; run --start glow first");
  const session = await stripe(`/checkout/sessions/${encodeURIComponent(item.sessionId)}`, {}, "products-services");
  if (session.status !== "complete" || session.payment_status !== "paid") { result("BLOCKED", "Glow hosted Checkout not paid", `status=${session.status}; payment_status=${session.payment_status}`); console.log(item.checkoutUrl); return; }
  if (Number(session.amount_total) !== item.amountMinor || session.currency?.toUpperCase() !== "GBP" || session.metadata?.merchant_entity !== "madhouse_products_services" || session.metadata?.glow_purchase_id !== item.purchaseId || session.customer !== item.stripeCustomerId) throw new Error("Glow Checkout customer, merchant, amount or currency did not match its database fixture");
  const paymentIntentId = typeof session.payment_intent === "string" ? session.payment_intent : session.payment_intent?.id;
  if (!paymentIntentId) throw new Error("Paid Glow Checkout has no PaymentIntent");
  const intent = await stripe(`/payment_intents/${encodeURIComponent(paymentIntentId)}`, {}, "products-services");
  if (intent.status !== "succeeded" || intent.amount_received !== item.amountMinor || intent.metadata?.glow_purchase_id !== item.purchaseId || intent.metadata?.merchant_entity !== "madhouse_products_services") throw new Error("Glow PaymentIntent does not verify the exact purchase and merchant");
  const priorLots = await supabase(`/club_service_credit_lots?organisation_id=eq.${ORG}&source_reference=eq.${encodeURIComponent(item.purchaseId)}&select=id`);
  if (priorLots.length) throw new Error("Unexpected Glow credit exists before the verified Stripe webhook");
  const events = await stripe("/events?types%5B%5D=checkout.session.completed&limit=100", {}, "products-services");
  const paidEvent = events.data?.find(event => event.data?.object?.id === item.sessionId);
  if (!paidEvent) throw new Error("Stripe has no provider-side paid Checkout event for Glow purchase");
  const delivered = await postStripeWebhook(paidEvent, "products-services");
  if (!delivered.ok) throw new Error(`Glow signed Products & Services webhook returned HTTP ${delivered.status}`);
  const sales = await supabase(`/club_glow_sales?organisation_id=eq.${ORG}&stripe_payment_intent_id=eq.${encodeURIComponent(paymentIntentId)}&select=id,minutes,amount_minor,tender_type,stripe_account_id,refunded_minor,status`);
  const lots = await supabase(`/club_service_credit_lots?organisation_id=eq.${ORG}&source_type=eq.purchased&source_reference=eq.${encodeURIComponent(sales[0]?.id ?? "")}&select=id,original_quantity,remaining_quantity,credit_key`);
  if (sales.length !== 1 || sales[0].minutes !== item.minutes || sales[0].amount_minor !== item.amountMinor || sales[0].tender_type !== "external_card" || sales[0].stripe_account_id !== process.env.STRIPE_PRODUCTS_SERVICES_ACCOUNT_ID || lots.length !== 1 || lots[0].original_quantity !== item.minutes || lots[0].remaining_quantity !== item.minutes || lots[0].credit_key !== "sunbed_minutes") throw new Error("Glow webhook did not create exactly one correctly routed sale and minute credit");
  const replay = await postStripeWebhook(paidEvent, "products-services");
  if (!replay.ok) throw new Error(`Duplicate Glow Stripe event replay returned HTTP ${replay.status}`);
  const duplicateLots = await supabase(`/club_service_credit_lots?organisation_id=eq.${ORG}&source_type=eq.purchased&source_reference=eq.${encodeURIComponent(sales[0].id)}&select=id`);
  if (duplicateLots.length !== 1) throw new Error("Duplicate Glow webhook created duplicate minute credits");
  const refund = await stripe("/refunds", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", "Idempotency-Key": `madhouse-glow-acceptance-refund-${paymentIntentId}` }, body: form({ payment_intent: paymentIntentId }) }, "products-services");
  if (refund.status !== "succeeded" || refund.amount !== item.amountMinor) throw new Error("Glow Stripe test refund was not fully accepted");
  item.refundId = refund.id; await saveState(state);
  const refundEvents = await stripe("/events?types%5B%5D=charge.refunded&limit=100", {}, "products-services");
  const refundEvent = refundEvents.data?.find(event => event.data?.object?.payment_intent === paymentIntentId);
  if (!refundEvent) { result("BLOCKED", "Glow refund accepted; signed refund webhook not yet visible", refund.id); return; }
  const refundDelivered = await postStripeWebhook(refundEvent, "products-services");
  if (!refundDelivered.ok) throw new Error(`Glow refund webhook returned HTTP ${refundDelivered.status}`);
  const afterSale = (await supabase(`/club_glow_sales?id=eq.${encodeURIComponent(sales[0].id)}&organisation_id=eq.${ORG}&select=status,refunded_minor`))[0];
  const afterLots = await supabase(`/club_service_credit_lots?id=eq.${encodeURIComponent(lots[0].id)}&organisation_id=eq.${ORG}&select=remaining_quantity`);
  if (afterSale?.status !== "refunded" || afterSale.refunded_minor !== item.amountMinor || afterLots[0]?.remaining_quantity !== 0) throw new Error("Glow full refund did not reconcile to finance and revoke minute credit");
  const manager = await managerToken();
  const finance = await rpc("club_list_glow_finance_report", { p_organisation_id: ORG, p_from: item.createdAt, p_to: new Date().toISOString(), p_location_id: null }, manager);
  if (!finance || Number(finance.total_minor) < 0 || (finance.records ?? []).some(row => row.id === sales[0].id)) throw new Error("Refunded Glow sale remained in net financial revenue reporting");
  result("PASS", "Glow Zone paid Stripe purchase, minute allocation, duplicate replay and refund", `PaymentIntent ${paymentIntentId}; 30 minutes granted once then fully reversed`);
}
async function startGlowFailedPayment() {
  assertEnvironment({ needsFranchise: false, needsPss: true });
  if (process.env.R12_GLOW_ZONE_ORGANISATION_ID !== ORG) throw new Error(`Set R12_GLOW_ZONE_ORGANISATION_ID=${ORG} in the isolated Preview`);
  const state = await loadState(); const identity = state.glow; const key = "glow-failure";
  if (!identity?.userId || !identity?.customerId) throw new Error("Run --start glow first to create and age-verify the disposable Glow customer");
  if (state[key]?.sessionId) { result("PASS", "Glow declined-card Checkout resumed", `purchase ${state[key].purchaseId}`); console.log(`Hosted Checkout: ${state[key].checkoutUrl}`); console.log("Resume: npm run acceptance:madhouse -- --resume glow-failure"); return; }
  const account = await stripe("/account", {}, "products-services");
  if (account.id !== process.env.STRIPE_PRODUCTS_SERVICES_ACCOUNT_ID || account.livemode) throw new Error("Glow decline scenario requires the configured Products & Services Stripe test account");
  const fixture = { runId: randomUUID(), userId: identity.userId, customerId: identity.customerId, email: identity.email, createdAt: new Date().toISOString() };
  state[key] = fixture; await saveState(state);
  const password = `${randomUUID()}!aA9`;
  await supabase(`/auth/v1/admin/users/${encodeURIComponent(fixture.userId)}`, { method: "PUT", body: JSON.stringify({ password }) });
  const access = await signIn(fixture.email, password);
  const idem = `madhouse-glow-declined-acceptance:${fixture.runId}`;
  const purchase = await rpc("club_glow_prepare_stripe_purchase", { p_organisation_id: ORG, p_items: [{ id: "standard-30", quantity: 1 }], p_idempotency_key: idem }, access);
  if (!purchase?.purchase_id || Number(purchase.amount_minor) !== 1500 || Number(purchase.minutes) !== 30) throw new Error("Glow declined-card fixture does not match the authoritative package total");
  fixture.purchaseId = purchase.purchase_id; fixture.amountMinor = 1500; fixture.minutes = 30; await saveState(state);
  const stripeCustomer = await stripe("/customers", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", "Idempotency-Key": `r12-glow-customer-${fixture.purchaseId}` }, body: form({ email: fixture.email, "metadata[r12_customer_id]": fixture.customerId, "metadata[r12_user_id]": fixture.userId, "metadata[glow_purchase_id]": fixture.purchaseId, "metadata[merchant_entity]": "madhouse_products_services" }) }, "products-services");
  const checkout = await stripe("/checkout/sessions", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", "Idempotency-Key": `r12-glow-zone-${fixture.purchaseId}` }, body: form({ mode: "payment", success_url: `${BASE}/glow-zone/buy?payment=processing&purchase_id=${fixture.purchaseId}`, cancel_url: `${BASE}/glow-zone/buy?payment=cancelled&purchase_id=${fixture.purchaseId}`, customer: stripeCustomer.id, client_reference_id: fixture.purchaseId, "payment_method_types[0]": "card", "line_items[0][quantity]": 1, "line_items[0][price_data][currency]": "gbp", "line_items[0][price_data][unit_amount]": fixture.amountMinor, "line_items[0][price_data][product_data][name]": "30 Glow Zone minutes", "metadata[glow_purchase_id]": fixture.purchaseId, "metadata[merchant_entity]": "madhouse_products_services", "metadata[r12_user_id]": fixture.userId, "metadata[r12_customer_id]": fixture.customerId, "payment_intent_data[metadata][glow_purchase_id]": fixture.purchaseId, "payment_intent_data[metadata][merchant_entity]": "madhouse_products_services", "payment_intent_data[metadata][r12_user_id]": fixture.userId, "payment_intent_data[metadata][r12_customer_id]": fixture.customerId }) }, "products-services");
  if (!checkout.id || !checkout.url || checkout.amount_total !== fixture.amountMinor) throw new Error("Stripe test Checkout does not match the declined-card fixture");
  const stored = await rpc("club_glow_store_stripe_purchase_session", { p_purchase_id: fixture.purchaseId, p_account_id: process.env.STRIPE_PRODUCTS_SERVICES_ACCOUNT_ID, p_session_id: checkout.id, p_checkout_url: checkout.url, p_customer_id: stripeCustomer.id }, process.env.SUPABASE_SERVICE_ROLE_KEY);
  if (!stored?.stored) throw new Error("Glow decline Checkout session could not be bound to the test customer");
  fixture.sessionId = checkout.id; fixture.checkoutUrl = checkout.url; await saveState(state);
  result("PASS", "Glow decline fixture and Stripe test Checkout prepared", `purchase ${fixture.purchaseId}; enter Stripe test card 4000000000000002`);
  console.log(`Hosted Checkout: ${checkout.url}`);
  console.log("Resume: npm run acceptance:madhouse -- --resume glow-failure");
}
async function resumeGlowFailedPayment() {
  assertEnvironment({ needsFranchise: false, needsPss: true });
  if (process.env.R12_GLOW_ZONE_ORGANISATION_ID !== ORG) throw new Error(`Set R12_GLOW_ZONE_ORGANISATION_ID=${ORG} in the isolated Preview`);
  const state = await loadState(); const item = state["glow-failure"];
  if (!item?.sessionId) throw new Error("No declined-card fixture; run --start glow-failure first");
  const session = await stripe(`/checkout/sessions/${encodeURIComponent(item.sessionId)}`, {}, "products-services");
  if (session.payment_status === "paid") throw new Error("Declined-card scenario unexpectedly received a successful payment; this fixture must not be accepted as failure");
  const events = await stripe("/events?types%5B%5D=payment_intent.payment_failed&limit=100", {}, "products-services");
  const failed = events.data?.find(event => event.data?.object?.metadata?.glow_purchase_id === item.purchaseId);
  if (!failed) { result("BLOCKED", "Glow test card has not produced a declined PaymentIntent", `Checkout status=${session.status}; use Stripe test card 4000000000000002, then resume`); return; }
  const delivered = await postStripeWebhook(failed, "products-services");
  if (!delivered.ok) throw new Error(`Glow declined PaymentIntent webhook returned HTTP ${delivered.status}`);
  const purchase = (await supabase(`/club_glow_stripe_purchases?id=eq.${encodeURIComponent(item.purchaseId)}&organisation_id=eq.${ORG}&select=state`))[0];
  const since = encodeURIComponent(item.createdAt);
  const sales = await supabase(`/club_glow_sales?organisation_id=eq.${ORG}&user_id=eq.${encodeURIComponent(item.userId)}&created_at=gte.${since}&select=id`);
  const credits = await supabase(`/club_service_credit_lots?organisation_id=eq.${ORG}&user_id=eq.${encodeURIComponent(item.userId)}&credit_key=eq.sunbed_minutes&source_type=eq.purchased&created_at=gte.${since}&select=id`);
  if (purchase?.state !== "pending" || sales.length || credits.length) throw new Error("Declined Glow PaymentIntent created sale/minute credits or closed a still-retryable Checkout");
  const replay = await postStripeWebhook(failed, "products-services");
  if (!replay.ok) throw new Error(`Duplicate declined PaymentIntent event replay returned HTTP ${replay.status}`);
  const after = await supabase(`/club_service_credit_lots?organisation_id=eq.${ORG}&user_id=eq.${encodeURIComponent(item.userId)}&credit_key=eq.sunbed_minutes&source_type=eq.purchased&created_at=gte.${since}&select=id`);
  if (after.length) throw new Error("Declined event replay created Glow minutes");
  result("PASS", "Glow failed card payment and duplicate failure event produce no minute credit", `declined event ${failed.id}; Checkout remains retryable`);
}
async function startScenario(kind) {
  if (kind === "commerce") return startCommerceScenario();
  if (kind === "existing-setup") return startExistingMemberSetup();
  if (kind === "existing-obligation") return startExistingMemberObligation();
  if (kind === "gocardless") return reconcileGoCardlessSandbox();
  if (kind === "glow") return startGlowPurchase();
  if (kind === "glow-failure") return startGlowFailedPayment();
  const productIdEnv = kind === "day-pass" ? "R12_ACCEPTANCE_DAY_PASS_PRODUCT_ID"
    : kind === "week-pass" ? "R12_ACCEPTANCE_WEEK_PASS_PRODUCT_ID" : "R12_ACCEPTANCE_PRODUCT_ID";
  const productId = requireValue(process.env[productIdEnv], `${productIdEnv} (isolated Madhouse product UUID)`);
  const state = await loadState();
  const key = kind;
  const account = await stripe("/account");
  if (account.id !== process.env.STRIPE_FRANCHISE_ACCOUNT_ID || account.livemode) throw new Error("Stripe credential/account does not match the configured test Franchise account");
  const listing = await rpc("club_list_joinable_memberships", { p_organisation_id: ORG }, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY);
  const products = Array.isArray(listing) ? listing : [];
  const product = products.find(item => item.id === productId);
  if (!product) throw new Error("Configured product is not a joinable paid product in the pinned Madhouse organisation");
  const isMonthly = product.billing === "monthly" || product.billing === "monthly_recurring";
  if ((kind === "monthly") !== isMonthly) throw new Error(`Configured product billing is ${product.billing}; it does not match scenario ${kind}`);
  const passDays = kind === "day-pass" ? 1 : kind === "week-pass" ? 7 : null;
  if (passDays !== null && Number(product.duration_days) !== passDays) throw new Error(`${kind} product must last exactly ${passDays} days`);
  let fixture = state[key];
  if (fixture?.linked) {
    result("PASS", `${kind} fixture reused`, `request ${fixture.requestId}; no duplicate fixture created`);
    console.log(`Resume with: npm run acceptance:madhouse -- --resume ${kind}`);
    if (fixture.checkoutUrl) console.log(`Hosted Checkout: ${fixture.checkoutUrl}`);
    return;
  }
  if (!fixture) {
    const runId = randomUUID();
    fixture = { runId, email: `r12-acceptance+${runId}@example.test`, productId, createdAt: new Date().toISOString() };
    state[key] = fixture;
    await saveState(state);
  }
  const password = `${randomUUID()}!aA9`;
  let userId = fixture.userId;
  if (!userId) {
    const user = await supabase("/auth/v1/admin/users", { method: "POST", body: JSON.stringify({ email: fixture.email, password, email_confirm: true, user_metadata: { first_name: "R12", last_name: "Acceptance" } }) });
    userId = user.id;
    fixture.userId = userId;
    await saveState(state);
  } else {
    await supabase(`/auth/v1/admin/users/${encodeURIComponent(userId)}`, { method: "PUT", body: JSON.stringify({ password }) });
  }
  const accessToken = await signIn(fixture.email, password);
  const joinArgs = {
    p_organisation_id: ORG, p_product_id: productId, p_home_location_id: null,
    p_first_name: "R12", p_last_name: "Acceptance", p_email: fixture.email, p_phone: "+447700900123",
    p_date_of_birth: "1990-01-01", p_address_line_1: "1 Test Lane", p_address_line_2: "",
    p_town_city: "Testville", p_postcode: "S1 1AA", p_emergency_name: "Test Contact", p_emergency_phone: "+447700900124",
    p_terms_accepted: true, p_privacy_accepted: true, p_marketing_consent: false,
    p_payment_method: "card", p_idempotency_key: `madhouse-acceptance:${kind}:${fixture.runId}`,
  };
  const join = await rpc("club_start_membership_joining_optional_home_location", joinArgs, accessToken);
  const requestId = join?.request?.id;
  if (!requestId) throw new Error("Application membership-start RPC returned no request identity");
  const joinReplay = await rpc("club_start_membership_joining_optional_home_location", joinArgs, accessToken);
  if (joinReplay?.request?.id !== requestId) throw new Error("Join request replay created a second membership request");
  fixture.requestId = requestId;
  fixture.durationDays = join?.product?.duration_days == null ? null : Number(join.product.duration_days);
  await saveState(state);
  const prePayment = await supabase(`/club_membership_join_requests?id=eq.${encodeURIComponent(requestId)}&organisation_id=eq.${ORG}&select=membership_id,upfront_payment_state`);
  if (!prePayment[0] || prePayment[0].membership_id || prePayment[0].upfront_payment_state === "confirmed") throw new Error("Membership/access changed before a confirmed provider payment");
  const preHolders = await supabase(`/club_membership_holders?user_id=eq.${encodeURIComponent(userId)}&select=membership_id`);
  const preAccess = await supabase(`/club_entitlement_grants?user_id=eq.${encodeURIComponent(userId)}&organisation_id=eq.${ORG}&entitlement_key=eq.gym_access&select=id`);
  if (preHolders.length || preAccess.length) throw new Error("Fresh synthetic identity already has membership/access before payment");
  const context = await rpc("club_prepare_stripe_membership_attempt", { p_request_id: requestId, p_replace_reference: null }, accessToken);
  if (!context || context.membership_product_id !== productId) throw new Error("Application could not prepare the Stripe membership attempt");
  const accountId = process.env.STRIPE_FRANCHISE_ACCOUNT_ID;
  const bind = await rpc("club_bind_stripe_join_account", { p_request_id: requestId, p_account_id: accountId });
  if (bind?.error) throw new Error("Could not bind isolated membership attempt to the configured test Stripe account");
  const { createStripeCheckoutSession } = await import("../lib/stripe-join-provider.ts");
  const created = await createStripeCheckoutSession({
    requestId, generation: context.stripe_checkout_generation, membershipProductId: productId,
    email: context.email, productName: context.product_name, checkoutKind: context.checkout_kind,
    joiningFeeMinor: context.joining_fee_minor, recurringAmountMinor: context.first_period_minor,
    upfrontAmountMinor: context.upfront_amount_minor, currency: context.currency, stripeCustomerId: context.stripe_customer_id,
    successUrl: `${BASE}/join/madhouse-gym?billing=card-returned`, cancelUrl: `${BASE}/join/madhouse-gym?billing=card-cancelled`,
  });
  const providerReplay = await createStripeCheckoutSession({
    requestId, generation: context.stripe_checkout_generation, membershipProductId: productId,
    email: context.email, productName: context.product_name, checkoutKind: context.checkout_kind,
    joiningFeeMinor: context.joining_fee_minor, recurringAmountMinor: context.first_period_minor,
    upfrontAmountMinor: context.upfront_amount_minor, currency: context.currency, stripeCustomerId: context.stripe_customer_id,
    successUrl: `${BASE}/join/madhouse-gym?billing=card-returned`, cancelUrl: `${BASE}/join/madhouse-gym?billing=card-cancelled`,
  });
  if (providerReplay.id !== created.id) throw new Error("Stripe Checkout request replay created a second session");
  if (!created.id || !created.url || created.amount_total !== Number(context.upfront_amount_minor)) throw new Error("Stripe Checkout amount/session did not match server-prepared membership total");
  fixture.sessionId = created.id;
  fixture.checkoutUrl = created.url;
  fixture.expectedTotalMinor = Number(context.upfront_amount_minor);
  fixture.expectedRecurringMinor = Number(context.first_period_minor);
  fixture.expectedJoiningFeeMinor = Number(context.joining_fee_minor);
  await saveState(state);
  const saved = await rpc("club_store_stripe_join_resource", { p_request_id: requestId, p_checkout_session_id: created.id, p_payment_intent_id: created.payment_intent ?? null, p_customer_id: created.customer ?? null, p_subscription_id: created.subscription ?? null });
  if (saved?.error) throw new Error("Could not link the test Stripe session to the isolated membership attempt");
  fixture.linked = true;
  fixture.userId = userId;
  await saveState(state);
  result("PASS", `${kind} fixture and application payment attempt prepared`, `synthetic user; request ${requestId}`);
  console.log("BLOCKED  Complete this hosted Stripe test Checkout in the browser, then resume:");
  console.log(`  ${created.url}`);
  console.log(`  npm run acceptance:madhouse -- --resume ${kind}`);
}

async function startCommerceScenario() {
  assertEnvironment({ needsFranchise: false, needsPss: true });
  const caseName = process.env.R12_ACCEPTANCE_COMMERCE_CASE ?? "shop";
  if (!/^[a-z0-9-]{1,24}$/.test(caseName)) throw new Error("R12_ACCEPTANCE_COMMERCE_CASE must be a short lowercase identifier");
  const stateKey = `commerce:${caseName}`;
  const productId = requireValue(process.env.R12_ACCEPTANCE_COMMERCE_PRODUCT_ID, "R12_ACCEPTANCE_COMMERCE_PRODUCT_ID (sellable online product UUID in isolated Madhouse)");
  const locationId = requireValue(process.env.R12_ACCEPTANCE_LOCATION_ID, "R12_ACCEPTANCE_LOCATION_ID (active Madhouse location UUID)");
  const state = await loadState();
  const membershipFixture = state.monthly;
  if (!membershipFixture?.userId || !membershipFixture?.requestId) throw new Error("Complete --start monthly and its hosted Checkout first; commerce requires an active synthetic member");
  const membershipState = await supabase(`/club_membership_join_requests?id=eq.${encodeURIComponent(membershipFixture.requestId)}&organisation_id=eq.${ORG}&select=membership_id,upfront_payment_state`);
  if (membershipState[0]?.upfront_payment_state !== "confirmed" || !membershipState[0]?.membership_id) throw new Error("Commerce requires the synthetic monthly membership to be paid and active");
  let fixture = state[stateKey];
  if (fixture?.linked) {
    result("PASS", "commerce order fixture reused", `attempt ${fixture.attemptId}; no duplicate order created`);
    console.log(`Resume with: npm run acceptance:madhouse -- --resume commerce`);
    if (fixture.checkoutUrl) console.log(`Hosted Checkout: ${fixture.checkoutUrl}`);
    return;
  }
  const acct = await stripe("/account", {}, "products-services");
  if (acct.id !== process.env.STRIPE_PRODUCTS_SERVICES_ACCOUNT_ID || acct.livemode) throw new Error("Products & Services key/account is not the configured test merchant");
  const runId = fixture?.runId ?? randomUUID();
  if (!fixture) {
    fixture = { runId, email: membershipFixture.email, userId: membershipFixture.userId, productId, locationId, createdAt: new Date().toISOString() };
    state[stateKey] = fixture;
    await saveState(state);
  }
  const password = `${randomUUID()}!aA9`;
  let userId = fixture.userId;
  await supabase(`/auth/v1/admin/users/${encodeURIComponent(userId)}`, { method: "PUT", body: JSON.stringify({ password }) });
  const accessToken = await signIn(fixture.email, password);
  const payload = await rpc("club_begin_stripe_commerce_attempt", {
    p_organisation_id: ORG, p_location_id: locationId,
    p_items: [{ product_id: productId, quantity: 1 }], p_idempotency_key: `madhouse-acceptance-commerce:${caseName}:${runId}`,
  }, accessToken);
  const orderReplay = await rpc("club_begin_stripe_commerce_attempt", {
    p_organisation_id: ORG, p_location_id: locationId,
    p_items: [{ product_id: productId, quantity: 1 }], p_idempotency_key: `madhouse-acceptance-commerce:${caseName}:${runId}`,
  }, accessToken);
  const order = payload?.order ?? {};
  const attempt = payload?.attempt ?? {};
  const lines = payload?.lines ?? [];
  const attemptId = attempt.id;
  if (!order.id || !attemptId || !lines.length || !Number.isSafeInteger(Number(order.total_minor))) throw new Error("Application commerce attempt RPC returned incomplete order or lines");
  if (orderReplay?.order?.id !== order.id || orderReplay?.attempt?.id !== attemptId) throw new Error("Commerce request replay created a duplicate order or payment attempt");
  if (order.status !== "pending_payment" || ["paid", "captured"].includes(String(attempt.status))) throw new Error("Commerce order was fulfilled before provider payment confirmation");
  fixture.orderId = order.id; fixture.attemptId = attemptId; fixture.amountMinor = Number(order.total_minor); fixture.currency = order.currency;
  await saveState(state);
  const { createStripeCommerceCheckoutSession } = await import("../lib/stripe-commerce-provider.ts");
  const created = await createStripeCommerceCheckoutSession({
    attemptId, orderId: order.id, userId, customerEmail: fixture.email, totalMinor: fixture.amountMinor, currency: String(fixture.currency).toUpperCase(),
    successUrl: `${BASE}/member-hub/shop?payment=processing&attempt_id=${encodeURIComponent(attemptId)}`,
    cancelUrl: `${BASE}/member-hub/shop?payment=cancelled&attempt_id=${encodeURIComponent(attemptId)}`,
    lines: lines.map(line => ({ productId: String(line.product_id), productName: String(line.product_name ?? "Club product"), stripeProductId: line.stripe_product_id ?? undefined, stripePriceId: line.stripe_price_id ?? undefined, quantity: Number(line.quantity), unitPriceMinor: Number(line.unit_price_minor), currency: String(line.currency ?? fixture.currency).toUpperCase() })),
  });
  const providerReplay = await createStripeCommerceCheckoutSession({
    attemptId, orderId: order.id, userId, customerEmail: fixture.email, totalMinor: fixture.amountMinor, currency: String(fixture.currency).toUpperCase(),
    successUrl: `${BASE}/member-hub/shop?payment=processing&attempt_id=${encodeURIComponent(attemptId)}`,
    cancelUrl: `${BASE}/member-hub/shop?payment=cancelled&attempt_id=${encodeURIComponent(attemptId)}`,
    lines: lines.map(line => ({ productId: String(line.product_id), productName: String(line.product_name ?? "Club product"), stripeProductId: line.stripe_product_id ?? undefined, stripePriceId: line.stripe_price_id ?? undefined, quantity: Number(line.quantity), unitPriceMinor: Number(line.unit_price_minor), currency: String(line.currency ?? fixture.currency).toUpperCase() })),
  });
  if (providerReplay.id !== created.id) throw new Error("Products & Services Checkout request replay created a second session");
  if (created.mode !== "payment" || created.amount_total !== fixture.amountMinor || !created.url) throw new Error("Products & Services Checkout differs from authoritative order total");
  fixture.sessionId = created.id; fixture.checkoutUrl = created.url; await saveState(state);
  const accountId = process.env.STRIPE_PRODUCTS_SERVICES_ACCOUNT_ID;
  await rpc("club_bind_stripe_commerce_account", { p_attempt_id: attemptId, p_account_id: accountId });
  await rpc("club_store_stripe_commerce_session", { p_attempt_id: attemptId, p_account_id: accountId, p_session_id: created.id, p_customer_id: created.customer ?? null });
  fixture.linked = true; await saveState(state);
  result("PASS", "commerce order and payment attempt prepared through application RPC", `order ${order.id}; attempt ${attemptId}; amount ${fixture.amountMinor} ${fixture.currency}`);
  console.log("BLOCKED  Complete the hosted Stripe test Checkout in the browser, then resume:");
  console.log(`  ${created.url}`);
  console.log("  npm run acceptance:madhouse -- --resume commerce");
}

function verifyWebhookSignature(raw, header, secret) {
  const entries = new URLSearchParams(header.replaceAll(",", "&"));
  const timestamp = entries.get("t");
  const signatures = entries.getAll("v1");
  if (!timestamp || !signatures.length || Math.abs(Date.now() / 1000 - Number(timestamp)) > 300) return false;
  const expected = createHmac("sha256", secret).update(`${timestamp}.${raw}`).digest("hex");
  return signatures.some(signature => { const a = Buffer.from(signature, "hex"); const b = Buffer.from(expected, "hex"); return a.length === b.length && timingSafeEqual(a, b); });
}
function signedEvent(event, secret = process.env.STRIPE_FRANCHISE_WEBHOOK_SECRET) {
  const timestamp = Math.floor(Date.now() / 1000);
  const raw = JSON.stringify(event);
  const signature = createHmac("sha256", secret).update(`${timestamp}.${raw}`).digest("hex");
  return { raw, header: `t=${timestamp},v1=${signature}` };
}
async function postStripeWebhook(event, merchant = "franchise") {
  const secret = merchant === "franchise" ? process.env.STRIPE_FRANCHISE_WEBHOOK_SECRET : process.env.STRIPE_PRODUCTS_SERVICES_WEBHOOK_SECRET;
  const { raw, header } = signedEvent(event, secret);
  if (!verifyWebhookSignature(raw, header, secret)) throw new Error("Internal Stripe signature self-check failed");
  const route = merchant === "franchise" ? "/api/webhooks/stripe" : "/api/webhooks/stripe/products-services";
  return fetch(`${BASE}${route}`, { method: "POST", headers: { "Content-Type": "application/json", "stripe-signature": header }, body: raw });
}
async function rejectSignedWebhook(event, merchant, route, expectedStatus) {
  const secret = merchant === "franchise" ? process.env.STRIPE_FRANCHISE_WEBHOOK_SECRET : process.env.STRIPE_PRODUCTS_SERVICES_WEBHOOK_SECRET;
  const { raw, header } = signedEvent(event, secret);
  const response = await fetch(`${BASE}${route}`, { method: "POST", headers: { "Content-Type": "application/json", "stripe-signature": header }, body: raw });
  if (response.status !== expectedStatus) throw new Error(`Expected rejection HTTP ${expectedStatus}, got ${response.status}`);
}
async function resumeScenario(kind) {
  if (kind === "commerce") return resumeCommerceScenario();
  if (kind === "existing-setup") return resumeExistingMemberSetup();
  if (kind === "existing-obligation") return resumeExistingMemberObligation();
  if (kind === "glow") return resumeGlowPurchase();
  if (kind === "glow-failure") return resumeGlowFailedPayment();
  const state = await loadState();
  const item = state[kind];
  if (!item?.sessionId) throw new Error(`No complete saved ${kind} attempt; rerun --start ${kind} to resume fixture preparation`);
  const session = await stripe(`/checkout/sessions/${encodeURIComponent(item.sessionId)}`);
  if (session.status !== "complete" || session.payment_status !== "paid") {
    result("BLOCKED", `${kind} hosted Checkout not paid`, `status=${session.status}; payment_status=${session.payment_status}`);
    console.log(`Complete the hosted Checkout: ${item.checkoutUrl}`);
    return;
  }
  const expectedMode = kind === "monthly" ? "subscription" : "payment";
  if (Number(session.amount_total) !== item.expectedTotalMinor || session.currency?.toUpperCase() !== "GBP"
    || session.metadata?.merchant_entity !== "madhouse_franchise" || session.mode !== expectedMode) throw new Error("Completed Stripe session amount, currency, mode or merchant differs from the expected Madhouse membership attempt");
  const lineItems = await stripe(`/checkout/sessions/${encodeURIComponent(item.sessionId)}/line_items?limit=10`);
  const chargedLines = (lineItems.data ?? []).reduce((sum, line) => sum + Number(line.amount_total ?? (Number(line.price?.unit_amount ?? 0) * Number(line.quantity ?? 0))), 0);
  if (chargedLines !== item.expectedTotalMinor || (item.expectedJoiningFeeMinor > 0 && !(lineItems.data ?? []).some(line => Number(line.price?.unit_amount) === item.expectedJoiningFeeMinor || Number(line.amount_total) === item.expectedJoiningFeeMinor))) throw new Error("Stripe line items do not prove the expected first payment and joining fee");
  const paymentIntentId = typeof session.payment_intent === "string" ? session.payment_intent : session.payment_intent?.id;
  const subscriptionId = typeof session.subscription === "string" ? session.subscription : session.subscription?.id;
  const customerId = typeof session.customer === "string" ? session.customer : session.customer?.id;
  if (!paymentIntentId || !customerId || (kind === "monthly" && !subscriptionId)) throw new Error("Paid Checkout lacks required authoritative Stripe references");
  const pi = await stripe(`/payment_intents/${encodeURIComponent(paymentIntentId)}`);
  if (pi.status !== "succeeded" || Number(pi.amount_received) !== item.expectedTotalMinor || pi.currency?.toUpperCase() !== "GBP") throw new Error("Stripe PaymentIntent failed amount/currency/status validation");
  const sub = subscriptionId ? await stripe(`/subscriptions/${encodeURIComponent(subscriptionId)}`) : null;
  if (kind === "monthly" && (sub.status !== "active" || Number(sub.items?.data?.[0]?.price?.unit_amount) !== item.expectedRecurringMinor || sub.items?.data?.[0]?.price?.recurring?.interval !== "month")) throw new Error("Stripe subscription amount/cadence does not match the configured Madhouse plan");
  if (kind !== "monthly" && subscriptionId) throw new Error("Fixed-term membership unexpectedly created recurring billing");
  const events = await stripe(`/events?types%5B%5D=checkout.session.completed&limit=100`);
  const paidEvent = events.data?.find(event => event.data?.object?.id === item.sessionId);
  if (!paidEvent) throw new Error("Stripe has no provider-side checkout.session.completed event for this session");
  let request = await supabase(`/rest/v1/club_membership_join_requests?id=eq.${encodeURIComponent(item.requestId)}&organisation_id=eq.${ORG}&select=id,user_id,membership_id,status,checkout_kind,upfront_payment_state,recurring_authority_state,upfront_amount_minor,first_period_minor,joining_fee_minor,stripe_checkout_session_id,stripe_customer_id,stripe_subscription_id`);
  request = request?.[0];
  if (!request) throw new Error("Join request missing from pinned organisation");
  if (request.upfront_payment_state !== "confirmed" || request.membership_id == null || request.user_id !== item.userId) {
    result("BLOCKED", "Stripe payment verified; application webhook reconciliation pending", `request=${request.id}; state=${request.upfront_payment_state}`);
    return;
  }
  if (request.stripe_checkout_session_id !== item.sessionId || request.stripe_customer_id !== customerId || (kind === "monthly" && request.stripe_subscription_id !== subscriptionId)) throw new Error("Application persisted Stripe references do not match the provider");
  if (kind === "monthly" && request.recurring_authority_state !== "confirmed") throw new Error("Monthly membership was not activated with verified recurring authority");
  const members = await supabase(`/club_membership_holders?membership_id=eq.${encodeURIComponent(request.membership_id)}&user_id=eq.${encodeURIComponent(item.userId)}&select=membership_id,user_id`);
  if (members.length !== 1) throw new Error(`Expected one membership holder record; found ${members.length}`);
  const allHolders = await supabase(`/club_membership_holders?user_id=eq.${encodeURIComponent(item.userId)}&select=membership_id`);
  if (allHolders.length !== 1) throw new Error(`Expected exactly one membership for synthetic identity; found ${allHolders.length}`);
  const membershipRows = await supabase(`/club_memberships?id=eq.${encodeURIComponent(request.membership_id)}&organisation_id=eq.${ORG}&select=id,status,starts_at,ends_at`);
  if (membershipRows.length !== 1 || membershipRows[0].status !== "active") throw new Error("Exactly one active membership record was not created");
  if (kind === "term" || kind === "day-pass" || kind === "week-pass") {
    if (!item.durationDays || !membershipRows[0].ends_at) throw new Error("Fixed-term membership has no expected expiry date");
    const elapsedDays = Math.round((Date.parse(membershipRows[0].ends_at) - Date.parse(membershipRows[0].starts_at)) / 86400000);
    if (elapsedDays !== item.durationDays) throw new Error(`Fixed-term membership end date differs from ${item.durationDays} configured days`);
    const requiredDays = kind === "day-pass" ? 1 : kind === "week-pass" ? 7 : item.durationDays;
    if (item.durationDays !== requiredDays) throw new Error(`${kind} duration differs from the acceptance definition (${requiredDays} days)`);
  }
  const grants = await supabase(`/club_entitlement_grants?membership_id=eq.${encodeURIComponent(request.membership_id)}&user_id=eq.${encodeURIComponent(item.userId)}&entitlement_key=eq.gym_access&select=id,scope,location_ids`);
  if (!grants.length || grants.some(grant => grant.scope !== "organisation")) throw new Error("Expected organisation-wide gym_access entitlement(s) after confirmed payment");
  if (kind === "monthly") {
    const arrangements = await supabase(`/club_membership_billing_arrangements?membership_id=eq.${encodeURIComponent(request.membership_id)}&organisation_id=eq.${ORG}&select=id,amount_minor,frequency,next_due_at,status`);
    if (arrangements.length !== 1 || Number(arrangements[0].amount_minor) !== item.expectedRecurringMinor || arrangements[0].frequency !== "monthly" || !arrangements[0].next_due_at) throw new Error("Exactly one recurring arrangement with the expected monthly amount and due date was not created");
    const stripePeriodEnd = Number(sub.current_period_end ?? sub.items?.data?.[0]?.current_period_end);
    if (!Number.isFinite(stripePeriodEnd) || Math.abs(Date.parse(arrangements[0].next_due_at) - stripePeriodEnd * 1000) > 36 * 60 * 60 * 1000) throw new Error("Application billing date does not align with Stripe's verified recurring period");
    const activeEvents = await supabase(`/club_stripe_membership_events?join_request_id=eq.${encodeURIComponent(request.id)}&event_type=eq.subscription_active&subscription_id=eq.${encodeURIComponent(subscriptionId)}&select=id,provider_event_key`);
    if (!activeEvents.length) throw new Error("Stripe active-subscription event was not reconciled for this membership");
    const eventRows = await supabase(`/club_stripe_membership_events?join_request_id=eq.${encodeURIComponent(request.id)}&provider_event_key=eq.${encodeURIComponent(paidEvent.id)}&select=id,provider_event_key`);
    if (eventRows.length !== 1) throw new Error("Signed Stripe event must be recorded exactly once in the application event ledger");
  } else {
    const arrangements = await supabase(`/club_membership_billing_arrangements?membership_id=eq.${encodeURIComponent(request.membership_id)}&organisation_id=eq.${ORG}&select=id`);
    if (arrangements.length) throw new Error("One-off pass created a recurring billing arrangement");
  }
  const replayResponse = await postStripeWebhook(paidEvent);
  if (!replayResponse.ok) throw new Error(`Duplicate signed Stripe event replay returned HTTP ${replayResponse.status}`);
  const invalidResponse = await fetch(`${BASE}/api/webhooks/stripe`, { method: "POST", headers: { "Content-Type": "application/json", "stripe-signature": "t=1,v1=bad" }, body: JSON.stringify(paidEvent) });
  if (invalidResponse.status !== 400) throw new Error(`Invalid webhook signature was not rejected (HTTP ${invalidResponse.status})`);
  const wrongMerchant = { ...paidEvent, account: "acct_wrongacceptance" };
  await rejectSignedWebhook(wrongMerchant, "franchise", "/api/webhooks/stripe", 400);
  const wrongAmount = structuredClone(paidEvent);
  wrongAmount.id = `evt_${randomUUID().replaceAll("-", "")}`;
  wrongAmount.data.object.amount_total = Number(wrongAmount.data.object.amount_total) + 1;
  const amountResponse = await postStripeWebhook(wrongAmount);
  if (amountResponse.ok) throw new Error("Membership webhook accepted an incorrect amount");
  const wrongCurrency = structuredClone(paidEvent);
  wrongCurrency.id = `evt_${randomUUID().replaceAll("-", "")}`;
  wrongCurrency.data.object.currency = "usd";
  const currencyResponse = await postStripeWebhook(wrongCurrency);
  if (currencyResponse.ok) throw new Error("Membership webhook accepted an incorrect currency");
  const wrongIdentity = structuredClone(paidEvent);
  wrongIdentity.id = `evt_${randomUUID().replaceAll("-", "")}`;
  wrongIdentity.data.object.metadata.join_request_id = randomUUID();
  const tenantResponse = await postStripeWebhook(wrongIdentity);
  if (tenantResponse.ok) throw new Error("Membership webhook accepted a nonexistent/cross-tenant join identity");
  const after = await supabase(`/rest/v1/club_membership_join_requests?id=eq.${encodeURIComponent(item.requestId)}&organisation_id=eq.${ORG}&select=membership_id`);
  if (after.length !== 1 || after[0].membership_id !== request.membership_id) throw new Error("Webhook replay changed membership identity");
  const financeRows = await supabase(`/club_provider_financial_transactions?organisation_id=eq.${ORG}&provider_type=eq.stripe&event_kind=eq.payment&payment_intent_reference=eq.${encodeURIComponent(paymentIntentId)}&select=id,amount_minor,currency,gross_minor,r12_duplicate,provider_metadata`);
  if (financeRows.length !== 1 || financeRows[0].amount_minor !== item.expectedTotalMinor || financeRows[0].gross_minor !== item.expectedTotalMinor
    || financeRows[0].currency !== "GBP" || financeRows[0].r12_duplicate) throw new Error("Purchase must have exactly one canonical financial record at the verified amount");
  const allocation = financeRows[0].provider_metadata ?? {};
  if (Number(allocation.joining_fee_revenue_minor) !== item.expectedJoiningFeeMinor
    || Number(allocation.membership_period_revenue_minor) !== item.expectedTotalMinor - item.expectedJoiningFeeMinor) {
    throw new Error("Canonical finance record does not allocate the payment correctly between fee and purchase revenue");
  }
  result("PASS", `${kind} real Stripe payment, webhook activation and replay protection`, `provider event ${paidEvent.id}; one membership holder; org-scope access`);
}

async function resumeCommerceScenario() {
  assertEnvironment({ needsFranchise: false, needsPss: true });
  const state = await loadState();
  const caseName = process.env.R12_ACCEPTANCE_COMMERCE_CASE ?? "shop";
  if (!/^[a-z0-9-]{1,24}$/.test(caseName)) throw new Error("R12_ACCEPTANCE_COMMERCE_CASE must be a short lowercase identifier");
  const item = state[`commerce:${caseName}`];
  if (!item?.sessionId || !item.linked) throw new Error("No linked commerce attempt; run --start commerce first");
  const session = await stripe(`/checkout/sessions/${encodeURIComponent(item.sessionId)}`, {}, "products-services");
  if (session.status !== "complete" || session.payment_status !== "paid") {
    result("BLOCKED", "Commerce hosted Checkout not paid", `status=${session.status}; payment_status=${session.payment_status}`);
    console.log(`Complete the hosted Checkout: ${item.checkoutUrl}`);
    return;
  }
  if (Number(session.amount_total) !== item.amountMinor || session.currency?.toUpperCase() !== String(item.currency).toUpperCase()
    || session.metadata?.merchant_entity !== "madhouse_products_services" || session.metadata?.payment_attempt_id !== item.attemptId) throw new Error("Checkout amount, currency, attempt or merchant metadata mismatch");
  const paymentIntentId = typeof session.payment_intent === "string" ? session.payment_intent : session.payment_intent?.id;
  const customerId = typeof session.customer === "string" ? session.customer : session.customer?.id;
  if (!paymentIntentId || !customerId) throw new Error("Completed commerce Checkout has no PaymentIntent/customer reference");
  const intent = await stripe(`/payment_intents/${encodeURIComponent(paymentIntentId)}`, {}, "products-services");
  if (intent.status !== "succeeded" || intent.amount_received !== item.amountMinor || intent.currency?.toUpperCase() !== String(item.currency).toUpperCase()
    || intent.metadata?.payment_attempt_id !== item.attemptId || intent.metadata?.merchant_entity !== "madhouse_products_services") throw new Error("Authoritative PaymentIntent does not match this commerce attempt");
  const eventList = await stripe("/events?types%5B%5D=checkout.session.completed&limit=100", {}, "products-services");
  const paidEvent = eventList.data?.find(event => event.data?.object?.id === item.sessionId);
  if (!paidEvent) throw new Error("Stripe lacks a provider checkout.session.completed event for commerce");
  const dbAttempt = async () => (await supabase(`/club_payment_attempts?id=eq.${encodeURIComponent(item.attemptId)}&organisation_id=eq.${ORG}&select=id,status,order_id,external_amount_minor,stripe_merchant_entity,stripe_account_id,stripe_checkout_session_id,stripe_payment_intent_id`))[0];
  const dbOrder = async () => (await supabase(`/club_orders?id=eq.${encodeURIComponent(item.orderId)}&organisation_id=eq.${ORG}&select=id,status,total_minor,currency`))[0];
  let attempt = await dbAttempt(); let order = await dbOrder();
  if (!attempt || !order) throw new Error("Commerce attempt/order disappeared from the pinned organisation");
  if (attempt.stripe_merchant_entity !== "madhouse_products_services" || attempt.stripe_account_id !== process.env.STRIPE_PRODUCTS_SERVICES_ACCOUNT_ID
    || attempt.stripe_checkout_session_id !== item.sessionId || attempt.external_amount_minor !== item.amountMinor) throw new Error("Persisted payment attempt is not bound to Products & Services with the exact checkout total");
  if (order.status !== "paid" && order.status !== "fulfilled") {
    result("BLOCKED", "Provider payment verified; commerce webhook is pending", `order=${order.status}; attempt=${attempt.status}`);
    return;
  }
  if (attempt.stripe_payment_intent_id !== paymentIntentId) throw new Error("Persisted PaymentIntent differs from Stripe");
  const pssAccount = process.env.STRIPE_PRODUCTS_SERVICES_ACCOUNT_ID;
  if (paidEvent.account && paidEvent.account !== pssAccount) throw new Error("Provider event belongs to the wrong Stripe account");
  const duplicate = await postStripeWebhook(paidEvent, "products-services");
  if (!duplicate.ok) throw new Error(`Duplicate commerce event replay returned HTTP ${duplicate.status}`);
  const paidRows = await supabase(`/club_payments?organisation_id=eq.${ORG}&external_reference=eq.${encodeURIComponent(paymentIntentId)}&select=id,amount_minor,currency,stripe_merchant_entity,stripe_account_id`);
  if (paidRows.length !== 1 || paidRows[0].amount_minor !== item.amountMinor || paidRows[0].currency !== item.currency
    || paidRows[0].stripe_merchant_entity !== "madhouse_products_services" || paidRows[0].stripe_account_id !== process.env.STRIPE_PRODUCTS_SERVICES_ACCOUNT_ID) throw new Error("Paid order must create exactly one Products & Services finance payment at the authoritative amount");
  const orderLines = await supabase(`/club_order_items?order_id=eq.${encodeURIComponent(item.orderId)}&organisation_id=eq.${ORG}&select=product_id,quantity,stock_tracked`);
  const stockLines = orderLines.filter(line => line.stock_tracked === true);
  if (stockLines.length) {
    const movements = await supabase(`/club_stock_movements?order_id=eq.${encodeURIComponent(item.orderId)}&movement_type=eq.sale&select=id,product_id,quantity_delta`);
    for (const line of stockLines) if (movements.filter(movement => movement.product_id === line.product_id && Number(movement.quantity_delta) === -Number(line.quantity)).length !== 1) throw new Error("Paid stock-tracked line lacks exactly one matching stock decrement");
  }
  const bad = await fetch(`${BASE}/api/webhooks/stripe/products-services`, { method: "POST", headers: { "Content-Type": "application/json", "stripe-signature": "t=1,v1=bad" }, body: JSON.stringify(paidEvent) });
  if (bad.status !== 400) throw new Error(`Products & Services endpoint accepted invalid signature (HTTP ${bad.status})`);
  await rejectSignedWebhook({ ...paidEvent, account: "acct_wrongacceptance" }, "products-services", "/api/webhooks/stripe/products-services", 400);
  const forgedAmount = structuredClone(paidEvent);
  forgedAmount.id = `evt_${randomUUID().replaceAll("-", "")}`;
  forgedAmount.data.object.amount_total = Number(forgedAmount.data.object.amount_total) + 1;
  const amountResponse = await postStripeWebhook(forgedAmount, "products-services");
  if (amountResponse.ok) throw new Error("Commerce webhook accepted an incorrect amount");
  const forgedCurrency = structuredClone(paidEvent);
  forgedCurrency.id = `evt_${randomUUID().replaceAll("-", "")}`;
  forgedCurrency.data.object.currency = "usd";
  const currencyResponse = await postStripeWebhook(forgedCurrency, "products-services");
  if (currencyResponse.ok) throw new Error("Commerce webhook accepted an incorrect currency");
  const refundForm = form({ payment_intent: paymentIntentId });
  const refund = await stripe("/refunds", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", "Idempotency-Key": `madhouse-acceptance-refund-${paymentIntentId}` }, body: refundForm }, "products-services");
  if (!refund.id || refund.status !== "succeeded" || refund.amount !== item.amountMinor) throw new Error("Stripe test refund was not fully accepted");
  item.refundId = refund.id;
  await saveState(state);
  const refundEvents = await stripe("/events?types%5B%5D=charge.refunded&limit=100", {}, "products-services");
  const refundEvent = refundEvents.data?.find(event => event.data?.object?.payment_intent === paymentIntentId);
  if (!refundEvent) {
    result("BLOCKED", "Stripe refund accepted; signed refund webhook not yet visible", refund.id);
    return;
  }
  const refundReplay = await postStripeWebhook(refundEvent, "products-services");
  if (!refundReplay.ok) throw new Error(`Refund event replay returned HTTP ${refundReplay.status}`);
  const updated = await dbOrder();
  const paymentRows = await supabase(`/club_payments?organisation_id=eq.${ORG}&external_reference=eq.${encodeURIComponent(paymentIntentId)}&select=id,status,amount_minor,currency,stripe_merchant_entity,stripe_account_id,stripe_refunded_minor`);
  if (updated?.status !== "refunded" || paymentRows.length !== 1 || paymentRows[0].status !== "refunded"
    || paymentRows[0].stripe_refunded_minor !== item.amountMinor || paymentRows[0].stripe_merchant_entity !== "madhouse_products_services"
    || paymentRows[0].stripe_account_id !== pssAccount) throw new Error("Refund reconciliation or merchant-specific finance ledger is incorrect");
  const eventLedger = await supabase(`/club_stripe_commerce_events?payment_attempt_id=eq.${encodeURIComponent(item.attemptId)}&provider_event_key=eq.${encodeURIComponent(paidEvent.id)}&select=id,provider_event_key`);
  if (eventLedger.length !== 1) throw new Error("Duplicate completion webhook created duplicate commerce finance event rows");
  result("PASS", "Commerce payment, Products & Services routing, duplicate replay and refund reconciliation", `order ${item.orderId}; payment ${paymentIntentId}; refund ${refund.id}`);
}

async function retryMembershipScenario(kind) {
  if (!new Set(["monthly", "term", "day-pass", "week-pass"]).has(kind)) throw new Error("Only membership and pass attempts support payment retry");
  assertEnvironment();
  const state = await loadState(); const fixture = state[kind];
  if (!fixture?.sessionId || !fixture.requestId) throw new Error(`No saved ${kind} attempt to retry`);
  const oldSession = await stripe(`/checkout/sessions/${encodeURIComponent(fixture.sessionId)}`);
  const rows = await supabase(`/club_membership_join_requests?id=eq.${encodeURIComponent(fixture.requestId)}&organisation_id=eq.${ORG}&select=upfront_payment_state,membership_id`);
  if (oldSession.status !== "expired" && rows[0]?.upfront_payment_state !== "failed") throw new Error("Retry refused: prior Checkout is neither expired nor confirmed failed; this prevents overlapping charges");
  if (rows[0]?.membership_id) throw new Error("Retry refused: membership already exists");
  const password = `${randomUUID()}!aA9`;
  await supabase(`/auth/v1/admin/users/${encodeURIComponent(fixture.userId)}`, { method: "PUT", body: JSON.stringify({ password }) });
  const accessToken = await signIn(fixture.email, password);
  const context = await rpc("club_prepare_stripe_membership_attempt", { p_request_id: fixture.requestId, p_replace_reference: fixture.sessionId }, accessToken);
  if (!context || context.stripe_checkout_generation < 2) throw new Error("Application did not advance the membership attempt generation");
  await rpc("club_bind_stripe_join_account", { p_request_id: fixture.requestId, p_account_id: process.env.STRIPE_FRANCHISE_ACCOUNT_ID });
  const { createStripeCheckoutSession } = await import("../lib/stripe-join-provider.ts");
  const created = await createStripeCheckoutSession({
    requestId: fixture.requestId, generation: context.stripe_checkout_generation, membershipProductId: context.membership_product_id,
    email: context.email, productName: context.product_name, checkoutKind: context.checkout_kind,
    joiningFeeMinor: context.joining_fee_minor, recurringAmountMinor: context.first_period_minor,
    upfrontAmountMinor: context.upfront_amount_minor, currency: context.currency, stripeCustomerId: context.stripe_customer_id,
    successUrl: `${BASE}/join/madhouse-gym?billing=card-returned`, cancelUrl: `${BASE}/join/madhouse-gym?billing=card-cancelled`,
  });
  await rpc("club_store_stripe_join_resource", { p_request_id: fixture.requestId, p_checkout_session_id: created.id, p_payment_intent_id: created.payment_intent ?? null, p_customer_id: created.customer ?? null, p_subscription_id: created.subscription ?? null });
  fixture.sessionId = created.id; fixture.checkoutUrl = created.url; fixture.linked = true;
  fixture.expectedTotalMinor = Number(context.upfront_amount_minor); fixture.expectedRecurringMinor = Number(context.first_period_minor);
  fixture.expectedJoiningFeeMinor = Number(context.joining_fee_minor);
  await saveState(state);
  result("PASS", `${kind} retry started as a new protected generation`, `generation=${context.stripe_checkout_generation}; prior session was ${oldSession.status}`);
  console.log(`Hosted Checkout: ${created.url}`);
  console.log(`Resume: npm run acceptance:madhouse -- --resume ${kind}`);
}

async function assertUnpaidScenario(kind) {
  if (!new Set(["monthly", "term", "day-pass", "week-pass"]).has(kind)) throw new Error("Unpaid-check applies to membership and pass Checkout scenarios");
  assertEnvironment();
  const fixture = (await loadState())[kind];
  if (!fixture?.sessionId) throw new Error(`No saved ${kind} Checkout session`);
  const session = await stripe(`/checkout/sessions/${encodeURIComponent(fixture.sessionId)}`);
  if (!(session.status === "open" || session.status === "expired" || session.payment_status === "unpaid")) throw new Error("Checkout is paid or in an ambiguous state; unpaid safeguard assertion refused");
  const rows = await supabase(`/club_membership_join_requests?id=eq.${encodeURIComponent(fixture.requestId)}&organisation_id=eq.${ORG}&select=membership_id,upfront_payment_state,recurring_authority_state`);
  const holders = await supabase(`/club_membership_holders?user_id=eq.${encodeURIComponent(fixture.userId)}&select=membership_id`);
  const grants = await supabase(`/club_entitlement_grants?user_id=eq.${encodeURIComponent(fixture.userId)}&organisation_id=eq.${ORG}&entitlement_key=eq.gym_access&select=id`);
  if (rows.length !== 1 || rows[0].membership_id || rows[0].upfront_payment_state === "confirmed" || rows[0].recurring_authority_state === "confirmed" || holders.length || grants.length) throw new Error("Unpaid/abandoned/failed Checkout incorrectly created a membership or access");
  result("PASS", `${kind} unpaid/abandoned Checkout has no membership or access`, `session=${session.status}; payment=${session.payment_status}`);
}
async function expireOpenCheckout(kind) {
  if (!new Set(["monthly", "term", "day-pass", "week-pass"]).has(kind)) throw new Error("Expire applies to membership and pass Checkout scenarios");
  assertEnvironment();
  const fixture = (await loadState())[kind];
  if (!fixture?.sessionId) throw new Error(`No saved ${kind} Checkout session`);
  const existing = await stripe(`/checkout/sessions/${encodeURIComponent(fixture.sessionId)}`);
  if (existing.status === "complete" || existing.payment_status === "paid") throw new Error("Refusing to expire a completed or paid Checkout");
  const expired = existing.status === "expired" ? existing : await stripe(`/checkout/sessions/${encodeURIComponent(fixture.sessionId)}/expire`, { method: "POST" });
  if (expired.status !== "expired") throw new Error("Stripe did not expire the unpaid Checkout session");
  await assertUnpaidScenario(kind);
  result("PASS", `${kind} abandoned Checkout expired in Stripe test mode`, fixture.sessionId);
}

async function main() {
  if (command === "--prepare") {
    result("PASS", "Prepared executable acceptance runner without external requests", `pinned project=${PROJECT}; organisation=${ORG}; scenarios: monthly, term, day-pass, week-pass, commerce, existing-setup, existing-obligation, gocardless, glow, glow-failure`);
    return;
  }
  if (!["--start", "--resume", "--retry", "--check-unpaid", "--expire"].includes(command) || !supported.has(scenario)) {
    console.error("Usage: npm run acceptance:madhouse -- --start|--resume|--retry|--check-unpaid|--expire <monthly|term|day-pass|week-pass|commerce|existing-setup|existing-obligation|gocardless|glow|glow-failure>");
    process.exitCode = 2;
    return;
  }
  assertEnvironment({
    needsFranchise: !["commerce", "gocardless", "glow", "glow-failure"].includes(scenario),
    needsPss: ["commerce", "glow", "glow-failure"].includes(scenario),
    allowGcCollections: scenario === "gocardless",
  });
  await assertPinnedOrganisation();
  if (command === "--start") await startScenario(scenario);
  else if (command === "--retry") await retryMembershipScenario(scenario);
  else if (command === "--check-unpaid") await assertUnpaidScenario(scenario);
  else if (command === "--expire") await expireOpenCheckout(scenario);
  else await resumeScenario(scenario);
}
main().catch(error => {
  const message = error instanceof Error ? error.message : "unknown error";
  const blocked = /Missing required configuration|must point to the pinned isolated project|must be the HTTPS Preview|pinned organisation .* not the active Madhouse Gym tenant|Refusing non-Preview|Refusing Supabase URL|Refusing live |must use test mode|outside sandbox|Set R12_GLOW_ZONE_ORGANISATION_ID=/i.test(message);
  result(blocked ? "BLOCKED" : "FAIL", `Madhouse payment acceptance${scenario ? ` · ${scenario}` : ""}`, message);
  process.exitCode = 1;
});
