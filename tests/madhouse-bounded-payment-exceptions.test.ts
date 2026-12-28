import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (path: string) => readFileSync(path, "utf8");
const pending = read("supabase/migrations/2027-04-29-madhouse-bounded-gocardless-pending-renewals.sql");
const exception = read("supabase/migrations/2027-04-30-madhouse-managed-payment-exceptions.sql");
const payer = read("supabase/migrations/2027-04-32-madhouse-in-gym-card-payer-classification.sql");
const fulfilment = read("supabase/migrations/2027-04-25-madhouse-order-fulfilment-recovery.sql");
const webhook = read("app/api/webhooks/gocardless/route.ts");

test("fulfilment migration accepts only the positively verified safe received-state allocator", () => {
  assert.match(fulfilment, /normalized_definition:=regexp_replace\(definition,'\[\[:space:\]\]\+',' ','g'\)/);
  assert.match(fulfilment, /status=''received''[\s\S]*?return to_jsonb\(d\);' in normalized_definition\)>0/);
  assert.match(fulfilment, /position\('order_ready_for_collection' in normalized_definition\)=0/);
  assert.match(fulfilment, /else\s+raise exception 'Supplier allocation notification block changed/);
});

test("GoCardless pending renewal preserves unpaid state and access only through verified provider dates", () => {
  assert.match(pending, /provider_status in \('created','pending_submission','submitted','confirmed','resubmission_requested','retry_scheduled'\)/);
  assert.match(pending, /club_madhouse_has_verified_previous_period_payment/);
  assert.match(pending, /charge_date\+5/);
  assert.match(pending, /resource_type='mandates'[\s\S]*action in \('failed','cancelled','expired','replaced'\)/);
  assert.match(pending, /then ''payment_pending'' else ''grace'' end/);
  assert.match(pending, /club_get_madhouse_open_arrears/);
  assert.match(pending, /current\.provider_mandate_reference=prior\.provider_mandate_reference/);
  assert.match(pending, /current\.provider_customer_reference=prior\.provider_customer_reference/);
  assert.match(pending, /holder\.membership_id=allocation\.membership_id and \(holder\.customer_id=allocation\.customer_id or exists\([\s\S]*?holder_customer\.user_id is not null[\s\S]*?holder\.user_id=holder_customer\.user_id\)/);
  assert.match(pending, /end if;\s+\$q\$\|\|needle;/);
  assert.doesNotMatch(pending, /then\$q\$\|\|needle\|\|';'/);
  assert.match(pending, /having count\(distinct prior\.membership_id\)=1 and count\(distinct prior\.customer_id\)=1/);
  assert.match(pending, /legacy_pending_payment_membership_ambiguous/);
  assert.match(pending, /pending\.candidate_count>1 then 'review_required'/);
  assert.match(pending, /if linked_customer is null then[\s\S]*?count\(distinct prior\.membership_id\)=1/);
  assert.doesNotMatch(pending, /insert into public\.club_provider_customer_identity_links[\s\S]*?legacy_payment_match/);
  assert.match(pending, /club_madhouse_verified_legacy_gocardless_pending_until\(selected\.id,now\(\)\)/);
  assert.match(pending, /club_refresh_madhouse_legacy_gocardless_pending_access/);
  assert.match(webhook, /verified_legacy_pending_access_refresh/);
  assert.match(pending, /paid\.provider_status='paid_out'/);
  assert.match(pending, /current\.provider_status in \('created','pending_customer_approval','pending_submission','submitted','confirmed','resubmission_requested','retry_scheduled'\)/);
  assert.match(pending, /current\.provider_status in \('created','pending_customer_approval','pending_submission','submitted','confirmed','failed','resubmission_requested','retry_scheduled'\)/);
  assert.match(pending, /prior\.due_at at time zone 'Europe\/London'\)::date\+7/);
  assert.match(pending, /club_record_madhouse_verified_legacy_gocardless_retry_date/);
  assert.match(webhook, /club_record_madhouse_verified_legacy_gocardless_retry_date/);
  assert.match(webhook, /"failed",\s+"resubmission_requested", "retry_scheduled"/);
  assert.doesNotMatch(pending, /set state=''paid''/);
});

test("Catley exception is a bounded audited record, never a payment or collection", () => {
  assert.match(exception, /p_membership_id<>'0845140d-2d83-417f-841e-3627404a1ae7'/);
  assert.match(exception, /p_customer_id<>'0ffca732-25b6-46b9-92bf-cfb4c19d655e'/);
  assert.match(exception, /p_agreed_payment_date<>date '2027-01-10'/);
  assert.match(exception, /hard_access_deadline=\(agreed_payment_date\+1\)::timestamp at time zone 'Europe\/London'/);
  assert.match(exception, /payments\.extend_grace/);
  assert.match(exception, /collection arrangement or processing payment requires review before this exception/);
  assert.match(exception, /grace_until:=public\.club_madhouse_management_exception_until\(selected\.id\)/);
  assert.match(exception, /public\.club_madhouse_management_exception_until\(selected\.id\)<=now\(\)/);
  assert.match(exception, /if p_organisation_id<>''fa44592a-1593-4ad3-a621-63a4a4bcbceb''::uuid then\\n      grace_until:=null; grace_eligible:=false;\\n    end if;/);
  assert.match(exception, /madhouse\.payment_exception_created/);
  assert.doesNotMatch(exception, /insert into public\.club_membership_billing_payments|insert into public\.club_membership_billing_arrangements|club_create_stripe|club_create_gocardless/i);
  assert.match(read("app/club/members/actions.ts"), /club_create_madhouse_management_payment_exception/);
});

test("staff payer classification distinguishes in-gym card from paid evidence", () => {
  assert.match(payer, /check\(expected_method in \('cash','in_gym_card'\)\)/);
  assert.match(payer, /club_confirm_madhouse_expected_payment_method/);
  assert.match(payer, /in \(''cash'',''in_gym_card''\)/);
  assert.match(read("components/club-membership-manager.tsx"), /<option value="in_gym_card">In-gym card<\/option>/);
});
