import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { paymentSetupEmailLabel } from "../lib/club-payment-setup-status";

const setupSql = readFileSync("supabase/migrations/2027-04-47-madhouse-member-recurring-stripe-setup.sql", "utf8");
const scheduleSql = readFileSync("supabase/migrations/2027-04-49-madhouse-counter-sale-recurring-schedules.sql", "utf8");
const queueSql = readFileSync("supabase/migrations/2027-04-50-madhouse-recurring-payment-setup-queue.sql", "utf8");
const bacsSql = readFileSync("supabase/migrations/2027-04-51-madhouse-bank-transfer-confirmation-constraint.sql", "utf8");
const lifetimeSql = readFileSync("supabase/migrations/2027-04-52-madhouse-golden-ticket-counter-sale.sql", "utf8");
const emailStatusSql = readFileSync("supabase/migrations/2027-04-53-madhouse-payment-setup-email-status.sql", "utf8");
const memberControl = readFileSync("components/member-stripe-payment-method.tsx", "utf8");
const staffSetupControl = readFileSync("components/club-existing-member-stripe-payments.tsx", "utf8");
const clubAction = readFileSync("app/club/members/actions.ts", "utf8");

test("member card setup is a future authorization and repeated authorized flow does not stage another checkout", () => {
  assert.match(setupSql, /where organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid\s+and action_kind='card_setup' and state in \('pending','method_authorized','subscription_pending'\)/);
  assert.match(setupSql, /'immediate_charge',false/);
  assert.match(memberControl, /canSetup && !authorisedFlow/);
  assert.match(memberControl, /Use this card for future payments|Authorise.*from/);
});

test("verified in-person recurring receipts create one manual future schedule, not a provider collection", () => {
  assert.match(scheduleSql, /after insert or update on public\.club_membership_counter_payments/);
  assert.match(scheduleSql, /new\.state<>'confirmed'/);
  assert.match(scheduleSql, /collection_control,collection_status,provider_authority_state/);
  assert.match(scheduleSql, /'r12','blocked','unknown'/);
  assert.match(scheduleSql, /new\.paid_through_date/);
  const backfill = scheduleSql.slice(scheduleSql.indexOf("do $backfill$"), scheduleSql.indexOf("$backfill$;", scheduleSql.indexOf("do $backfill$")));
  assert.match(backfill, /join public\.club_memberships cm on cm\.id=counter\.membership_id/);
  assert.match(backfill, /and cm\.status='active'/);
  assert.doesNotMatch(backfill, /join public\.club_memberships membership\s/);
  assert.match(scheduleSql, /coalesce\(shared\.agreed_amount_minor,product\.price_minor,new\.amount_minor\)/);
  assert.match(scheduleSql, /membership\.status<>'active'/);
  assert.match(scheduleSql, /arrangement\.collection_control<>'r12'/);
  assert.match(scheduleSql, /'collection_created',false,'provider_authority_created',false/);
  assert.match(scheduleSql, /on conflict \(arrangement_id,period_key\) do nothing/);
  assert.doesNotMatch(scheduleSql, /'not_applicable'/);
});

test("Club payment queue is server-authorized, venue-scoped, and opens profile setup controls", () => {
  assert.match(queueSql, /'payments\.take'/);
  assert.match(queueSql, /club_location_authorized\(p_organisation_id,payer\.preferred_location_id\)/);
  assert.match(queueSql, /coalesce\(arrangement\.customer_id,shared\.responsible_payer_customer_id\)/);
  assert.match(queueSql, /club_membership_holders holder/);
  assert.match(queueSql, /count\(distinct coalesce\(holder\.customer_id::text,holder\.user_id::text\)\)/);
  assert.doesNotMatch(queueSql, /membership\.customer_id/);
  assert.match(queueSql, /join public\.club_products product[\s\S]*product\.billing='recurring'/);
  assert.match(readFileSync("app/club/payments/setup/page.tsx", "utf8"), /ClubPaymentSetupQueue/);
  assert.match(readFileSync("components/club-payment-setup-queue.tsx", "utf8"), /Open member/);
});

test("BACS confirmation can attach the verified new membership without allowing provisional BACS access", () => {
  assert.match(bacsSql, /check\(method<>'bank_transfer' or provisional_expires_at is null\)/);
});

test("Golden Ticket counter sale records an authoritative receipt and never creates recurring collection", () => {
  assert.match(lifetimeSql, /is_lifetime and sellable and archived_at is null and price_minor>0/);
  assert.match(lifetimeSql, /state,reconciliation_state,[\s\S]*'confirmed','verified'/);
  assert.match(lifetimeSql, /'recurring_collection_created',false/);
  assert.match(lifetimeSql, /'provider_transaction_fabricated',false/);
  assert.match(clubAction, /club_record_madhouse_golden_ticket_counter_sale/);
});

test("setup email status is shown from the durable outbox without claiming delivery", () => {
  assert.match(emailStatusSql, /left join lateral\(select n\.state,n\.sent_at,n\.last_attempt_at,n\.attempts,n\.failure_message/);
  assert.match(emailStatusSql, /related_type='club_existing_member_payment_flow'/);
  assert.match(staffSetupControl, /email_delivery_state/);
  assert.equal(paymentSetupEmailLabel("pending"), "Queued");
  assert.equal(paymentSetupEmailLabel("processing"), "Sending");
  assert.equal(paymentSetupEmailLabel("sent"), "Sent");
  assert.equal(paymentSetupEmailLabel("failed"), "Failed · staff review needed");
  assert.equal(paymentSetupEmailLabel(null), "Not emailed");
  assert.doesNotMatch(paymentSetupEmailLabel("sent"), /delivered/i);
});

test("current membership schema uses holder and shared-contract identities without inventing columns", () => {
  const concessionSql = readFileSync("supabase/migrations/2027-04-48-madhouse-concession-post-join-verification-and-owner-access.sql", "utf8");
  assert.match(setupSql, /club_membership_holders h/);
  assert.doesNotMatch(setupSql, /membership\.customer_id/);
  assert.doesNotMatch(setupSql, /provider_payment_method_reference/);
  assert.match(concessionSql, /set role='owner'/);
  assert.doesNotMatch(concessionSql, /set role='owner',updated_at/);
  assert.match(concessionSql, /club_membership_holders h/);
  assert.doesNotMatch(concessionSql, /m\.customer_id/);
  assert.match(emailStatusSql, /club_membership_holders h/);
  assert.doesNotMatch(emailStatusSql, /m\.customer_id/);
});

test("staff shared contract workflow remains separate from online couples checkout and preserves existing payment arrangements", () => {
  const onboarding = readFileSync("components/club-member-onboarding.tsx", "utf8");
  const publicJoin = readFileSync("components/madhouse-public-join.tsx", "utf8");
  const sharedSql = readFileSync("supabase/migrations/2026-12-21-02-club-shared-membership-creation-and-conversion.sql", "utf8");
  assert.match(onboarding, /createSharedMembershipAction/);
  assert.match(onboarding, /Couples Membership/);
  assert.match(publicJoin, /Couples Membership/);
  assert.match(sharedSql, /provider_arrangement_created',false/);
  assert.match(sharedSql, /external_collection_changed',false/);
});
