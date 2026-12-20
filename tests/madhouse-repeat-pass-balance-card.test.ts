import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { renderNotification } from "../lib/notification-templates";

const migration=readFileSync("supabase/migrations/2026-12-16-madhouse-repeat-passes-and-card-balance.sql","utf8");
const memberAction=readFileSync("app/club/join/actions.ts","utf8");
const shopAction=readFileSync("app/club/shop/actions.ts","utf8");
const webhook=readFileSync("app/api/webhooks/stripe/products-services/route.ts","utf8");
const shopPage=readFileSync("app/member-hub/shop/page.tsx","utf8");
const membershipPage=readFileSync("app/member-hub/profile/page.tsx","utf8");
const passUi=readFileSync("components/madhouse-repeat-pass-purchase.tsx","utf8");
const registration=readFileSync("supabase/deployment/2026-12-14-madhouse-final-production-ledger-registration.sql","utf8");
const memberSplitMigration=readFileSync("supabase/migrations/2026-12-15-madhouse-balance-card-split.sql","utf8");

test("repeat pass entry is history-gated, exact-price, private-health-screened and hidden for active full memberships",()=>{
  assert.match(migration,/club_list_my_madhouse_repeat_pass_options/);
  assert.match(migration,/p\.price_minor=case when p\.duration_days=1 then 500 else 1200 end/);
  assert.match(migration,/active_full_membership/);
  assert.match(migration,/payment_access_suspensions/);
  assert.match(migration,/interval '365 days'/);
  assert.match(migration,/scope in \('organisation','future_locations'\)/);
  assert.match(migration,/pg_advisory_xact_lock/);
  assert.match(memberAction,/p_answers_stored:false,p_storage_consent:false/);
  assert.match(memberAction,/healthChanged/);
  assert.match(membershipPage,/club_list_my_madhouse_repeat_pass_options/);
  assert.doesNotMatch(shopPage,/MadhouseBalanceCardTopup|MadhouseRepeatPassPurchase|club_list_my_madhouse_repeat_pass_options/);
  assert.match(readFileSync("app/member-hub/balance/page.tsx","utf8"),/MadhouseBalanceCardTopup/);
  assert.match(passUi,/not the validated PAR-Q\+/);
  assert.match(passUi,/No joining fee or new registration/);
});

test("repeat passes use Franchise membership Checkout and never the public joining action gate",()=>{
  const action=memberAction.slice(memberAction.indexOf("export async function startMadhouseRepeatPassAction"),memberAction.indexOf("type ProviderContext"));
  assert.match(action,/club_prepare_madhouse_repeat_pass/);
  assert.match(action,/prepareProvider\(requestId,"stripe"\)/);
  assert.match(action,/club_bind_stripe_join_account/);
  assert.match(action,/createStripeCheckoutSession/);
  assert.match(action,/storeProviderResource/);
  assert.doesNotMatch(action,/madhousePublicJoiningEnabled\(\)/);
  assert.match(migration,/or r\.madhouse_repeat_pass/);
});

test("Balance card top-ups are separate liability ledger credits behind signed merchant webhook handling",()=>{
  assert.match(shopAction,/club_begin_madhouse_balance_card_topup/);
  assert.match(shopAction,/madhouse_products_services/);
  assert.match(shopAction,/club_store_madhouse_balance_card_topup_session/);
  assert.match(webhook,/verifyStripeSignature\(body, request\.headers\.get\("stripe-signature"\), config\.webhookSecret\)/);
  assert.match(webhook,/club_record_madhouse_balance_card_topup_event/);
  assert.match(migration,/unique\(stripe_account_id,provider_event_key\)/);
  assert.match(migration,/stripe-balance-topup:'\|\|r\.id/);
  assert.match(migration,/values\([^;]*'top_up'/s);
  assert.match(migration,/status='suspended'/);
  assert.match(migration,/reversal_due_minor/);
  assert.match(migration,/grant execute on function public\.club_record_madhouse_balance_card_topup_event.*to service_role/);
  assert.match(shopAction,/Madhouse Balance top-up/);
  assert.doesNotMatch(shopAction,/club_payments\(.*top.?up/s);
});

test("staff card split is authorised, reserves Balance, routes the card leg to P&S, and retains canonical refund handling",()=>{
  assert.match(migration,/club_begin_staff_stripe_commerce_split_attempt/);
  assert.match(migration,/payments\.record_cash/);
  assert.match(migration,/club_balance_holds/);
  assert.match(migration,/madhouse_products_services/);
  assert.match(shopAction,/beginStaffExternalPaymentAttemptAction/);
  assert.match(webhook,/club_record_stripe_commerce_event/);
  assert.match(readFileSync("supabase/migrations/2026-12-11-club-pos-line-refunds.sql","utf8"),/club_issue_staff_line_refund/);
  assert.match(migration,/stripe_dispute_suspension_attempt_ids/);
  assert.match(migration,/p_amount_minor is distinct from r.amount_minor/);
  assert.match(migration,/p_refunded_minor>r.amount_minor/);
  assert.match(migration,/greatest\(0,r.amount_minor-r.reversed_minor\)/);
  assert.match(migration,/v_credit:=greatest\(0,r.amount_minor-r.reversed_minor\)/);
  assert.match(migration,/v_credit>0/);
  assert.match(migration,/status in \('pending','paid','failed','expired','refunded','disputed','reversal_due'\)/);
  assert.match(migration,/status='reversal_due'/);
});

test("repeat-pass eligibility SQL compiles as a writable function and retries are checked before pending-state rejection",()=>{
  const eligibility=migration.slice(migration.indexOf("create or replace function public.club_list_my_madhouse_repeat_pass_options"),migration.indexOf("create or replace function public.club_prepare_madhouse_repeat_pass"));
  const prepare=migration.slice(migration.indexOf("create or replace function public.club_prepare_madhouse_repeat_pass"),migration.indexOf("create table if not exists public.club_balance_card_topup_attempts"));
  assert.doesNotMatch(eligibility,/\bstable\b/i);
  assert.doesNotMatch(eligibility,/\bfor\s+(update|share)\b/i);
  assert.match(eligibility,/h\.customer_id=v_customer\)/);
  assert.ok(prepare.indexOf("idempotency_key=btrim(p_idempotency_key) for update") < prepare.indexOf("v_check:=public.club_list_my_madhouse_repeat_pass_options"));
  assert.match(migration,/v_customer\.user_id is null/);
  assert.match(migration,/v_customer\.user_id is distinct from v_user/);
  assert.match(migration,/acceptance_test/);
});

test("member and staff split checkout reuses the matching saved attempt before pending-attempt rejection",()=>{
  const memberSplit=memberSplitMigration.slice(memberSplitMigration.indexOf("create or replace function public.club_begin_stripe_commerce_split_attempt"),memberSplitMigration.indexOf("revoke all on function public.club_begin_stripe_commerce_split_attempt"));
  const staffSplit=migration.slice(migration.indexOf("create or replace function public.club_begin_staff_stripe_commerce_split_attempt"),migration.indexOf("revoke all on function public.club_list_my_madhouse_repeat_pass_options"));
  assert.ok(memberSplit.indexOf("idempotency_key=btrim(p_idempotency_key)||':stripe' for update") < memberSplit.indexOf("club_create_commerce_order("));
  assert.ok(staffSplit.indexOf("idempotency_key=btrim(p_idempotency_key) for update") < staffSplit.indexOf("club_create_commerce_order("));
  assert.match(migration,/Staff card checkout idempotency key does not match its saved order/);
  assert.match(memberSplitMigration,/Balance split idempotency key does not match its saved order/);
});

test("card top-up reversals preserve promotional credits and record any unrecovered customer-funded amount",()=>{
  assert.match(migration,/v_customer_funded_available/);
  assert.match(migration,/entry_type in \('top_up','refund'\) and amount_delta_minor>0/);
  assert.doesNotMatch(migration,/entry_type in \('top_up','promotional_credit'\) and amount_delta_minor>0/);
  assert.match(migration,/v_recoverable:=least\(v_reversal,v_balance,v_customer_funded_available\)/);
  assert.match(migration,/reversal_due_minor=reversal_due_minor\+\(v_reversal-v_recoverable\)/);
  assert.match(memberSplitMigration,/acceptance_test/);
  assert.match(migration,/acceptance_test/i);
});

test("existing repeat-pass migration stays outside this release's Production delta",()=>{
  assert.match(registration,/Never register or replay historical finance migrations/);
  assert.doesNotMatch(registration,/2026-12-16-madhouse-repeat-passes-and-card-balance\.sql/);
  assert.match(registration,/supabase\/migrations\/2026-12-18-production-madhouse-day-pass-acceptance\.sql/);
  assert.match(registration,/on conflict\s*\(migration_name\) do nothing/i);
  assert.match(registration,/checksum is distinct from v_sha/);
  assert.match(registration,/\$postflight\$/);
});

test("repeat pass email does not claim another membership agreement acceptance",()=>{
  const rendered=renderNotification({templateKey:"madhouse_join_welcome",payload:{name:"Sam",productName:"Gym Day Pass",checkoutKind:"day_pass",amountMinor:500,currency:"GBP",joiningFeeMinor:0,firstPeriodMinor:500,membershipStartsAt:"2026-12-14T10:00:00Z",membershipEndsAt:"2026-12-15T10:00:00Z",eligibleVenues:["Rotherham","Carlton"],repeatPass:true,accessUrl:"/member-hub/access"}});
  assert.equal(rendered.subject,"Your Madhouse Gym Day Pass is confirmed");
  assert.match(rendered.text,/buy another Day Pass or Week Pass from the Member app/i);
  assert.doesNotMatch(rendered.text,/ACCEPTED MADHOUSE MEMBERSHIP AGREEMENT/);
  assert.doesNotMatch(rendered.html,/AGREEMENT DELIVERY — TEST PREVIEW ONLY/);
});
