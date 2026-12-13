import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const action = readFileSync("app/club/payments/stripe-reconciliation/actions.ts", "utf8");
const panel = readFileSync("components/stripe-membership-reconciliation-panel.tsx", "utf8");
const page = readFileSync("app/club/payments/stripe-reconciliation/page.tsx", "utf8");
const diagnostic = readFileSync("supabase/diagnostics/2026-12-03-stripe-identity-link-rpc-read-diagnostic.sql", "utf8");
const membershipPayments = readFileSync("supabase/diagnostics/2026-12-13-madhouse-stripe-membership-payment-reconciliation-readonly.sql", "utf8");
const bulkPrerequisites = readFileSync("supabase/diagnostics/2026-12-13-stripe-bulk-approval-prerequisites-readonly.sql", "utf8");

test("Stripe membership read requires authorised Madhouse management and exact provider references", () => {
  assert.match(action, /\["owner", "gym_admin"\]\.includes\(context\.role\)/);
  assert.match(action, /context\.organisation\.slug !== "madhouse-gym"/);
  assert.match(action, /\["owner", "gym_admin"\]\.includes\(context\.role\)/);
  assert.match(action, /provider_subscription_reference === row\.id/);
  assert.match(action, /provider_customer_reference === customerId/);
  assert.match(action, /localMatchState: exact\.length === 1 \? "matched"/);
  assert.match(action, /changesMade: false/);
  assert.doesNotMatch(action, /customer_email|customer\.email|\.insert\(|\.update\(|\.upsert\(/);
});

test("Stripe reconciliation presents incomplete provider reads and exposes only sanitized customer counts", () => {
  assert.match(action, /records: value\.data\.length/);
  assert.match(action, /snapshotReadEvidence\(snapshot\)/);
  assert.doesNotMatch(action, /customers:\s*snapshot\.customers/);
  assert.match(panel, /result\.reads\.complete/);
  assert.match(panel, /localMatchState/);
  assert.match(page, /owner.*gym_admin/);
});

test("Stripe identity approval returns safe database diagnostic codes and preserves audited RPC boundary", () => {
  assert.match(action, /rpc\("club_link_verified_stripe_customer"/);
  assert.match(action, /const code = typeof error\.code === "string" && \/\^\[0-9A-Z\]\{5\}\$\//);
  assert.match(action, /code === "23505"/);
  assert.match(action, /code === "42501"/);
  assert.match(action, /Stripe customer identity link RPC failed/);
  assert.match(action, /transactionsAssociated: Number\(outcome\.transactions_associated \?\? 0\)/);
  assert.doesNotMatch(action, /error: error\.message/);
});

test("Stripe bulk approval is enabled, authorised, account-scoped and rechecks evidence once per bounded batch", () => {
  assert.match(action, /STRIPE_BULK_APPROVAL_LIMIT = 25/);
  assert.match(action, /stripeBulkEligibility\(candidates\)/);
  assert.match(action, /retrieveStripeCustomerDirectory\(account\)/);
  assert.match(action, /const evidence = await loadStripeIdentityEvidence\(input\.organisationId\)/);
  assert.match(action, /\^cus_\[A-Za-z0-9\]\+\$/);
  assert.match(action, /\["madhouse_franchise", "madhouse_products_services"\]/);
  assert.match(action, /saveStripeCustomerIdentityLink\(user\.id, \{/);
  assert.match(action, /new Set\(batch\.map/);
  assert.match(action, /context\.organisation\.slug !== "madhouse-gym"/);
  assert.match(action, /\["owner", "gym_admin"\]\.includes\(context\.role\)/);
  assert.match(panel, /Select all eligible/);
  assert.match(panel, /Clear selection/);
  assert.match(panel, /Retry failed records/);
  assert.match(panel, /stripeApprovalBatches\(approvals\)/);
  assert.match(panel, /Approve all selected/);
  assert.match(panel, /progress\.completed/);
  assert.doesNotMatch(action, /STRIPE_BULK_APPROVAL_ENABLED\s*=\s*false/);
  assert.doesNotMatch(panel, /Bulk approval locked pending isolated workflow validation/);
  const matching = readFileSync("lib/stripe-customer-matching.ts", "utf8");
  assert.match(matching, /conflictingAllocation/);
  assert.match(matching, /selected\.customerId !== approval\.customerId/);
});

test("Stripe history imports isolate failed rows and retry only selected account references idempotently", () => {
  assert.match(action, /p_transactions: \[row\]/);
  assert.match(action, /failedRecords\.push\(\{ reference:/);
  assert.match(action, /retryReferences\.has\(row\.provider_transaction_reference\)/);
  assert.match(action, /input\.retryReferences\.length > 1000/);
  assert.match(action, /du\)\_\[A-Za-z0-9\]/);
  assert.match(action, /retrieveStripeDisputeFinancialSnapshot/);
  assert.match(action, /\^d\[pu\]_\/\.test\(row\.reference\)/);
  assert.match(readFileSync("lib/stripe-subscription-reconciliation.ts", "utf8"), /\^d\[pu\]_\[A-Za-z0-9\]\+\$/);
  assert.match(panel, /Retry failed events/);
  assert.match(panel, /Failures \(/);
  assert.match(panel, /\{row\.message\} <code>\{row\.code\}<\/code>/);
});

test("Stripe approval diagnostic is read-only and covers RPC, audit, grants, constraints and conflicts", () => {
  assert.match(diagnostic, /begin read only/i);
  assert.match(diagnostic, /club_link_verified_stripe_customer/);
  assert.match(diagnostic, /club_audit_events/);
  assert.match(diagnostic, /has_function_privilege\('service_role'/);
  assert.match(diagnostic, /pg_constraint/);
  assert.match(diagnostic, /provider_account_key/);
  assert.match(diagnostic, /conflicting_allocated_transactions/);
  assert.doesNotMatch(diagnostic, /\b(insert|update|delete|grant|revoke)\s+(into|set|on|all|select)/i);
});

test("historical payment candidates accept standalone legacy evidence without treating generic success as membership", () => {
  assert.match(membershipPayments, /provider_account_key in \('madhouse_franchise','madhouse_products_services'\)/);
  assert.match(membershipPayments, /source_membership_reference/);
  assert.match(membershipPayments, /stripe_description/);
  assert.match(membershipPayments, /legacy membership reference in Stripe description or metadata/);
  assert.match(membershipPayments, /explicit membership description names the verified imported member/);
  assert.match(membershipPayments, /verified_recurring_amount_minor/);
  assert.match(membershipPayments, /related_refund_minor > 0/);
  assert.match(membershipPayments, /related_dispute_rows > 0 or e\.charge_disputed_flag/);
  assert.match(membershipPayments, /membership_purpose_evidence is null/);
  assert.match(membershipPayments, /manual approval required/);
  assert.doesNotMatch(membershipPayments, /when p\.invoice_reference is null then 'exclude/);
  assert.doesNotMatch(membershipPayments, /^\s*(update|insert|delete|alter|create|grant)\b/im);
});

test("bulk approval Production prerequisites are explicitly checkable without assuming repository migrations ran", () => {
  assert.match(bulkPrerequisites, /club_provider_customer_identity_links/);
  assert.match(bulkPrerequisites, /club_link_verified_stripe_customer\(uuid,uuid,text,text,uuid,text,text\)/);
  assert.match(bulkPrerequisites, /service_role_execute/);
  assert.match(bulkPrerequisites, /pg_get_functiondef/);
  assert.doesNotMatch(bulkPrerequisites, /^\s*(update|insert|delete|alter|create|grant)\b/im);
});
