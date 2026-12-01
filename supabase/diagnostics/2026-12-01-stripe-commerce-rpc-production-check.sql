-- READ ONLY: diagnose the Products & Services webhook RPC without reading
-- customer/payment data or changing Production.

select
  to_regprocedure('public.club_record_stripe_membership_event_for_account(uuid,integer,text,text,timestamptz,text,text,text,text,text,text,integer,text,text,text,timestamptz,timestamptz,text,text)') is not null as stripe_membership_rpc_present,
  to_regprocedure('public.club_record_stripe_commerce_event(text,uuid,text,text,text,timestamptz,text,text,text,integer,integer,text,text)') is not null as stripe_commerce_rpc_present,
  to_regprocedure('public.club_capture_payment_attempt(uuid,text)') is not null as capture_payment_attempt_dependency_present;

-- Enumerate every overload and its actual argument names/types, security mode,
-- and service_role EXECUTE grant. This distinguishes a missing function from
-- an identity-signature mismatch.
select p.oid::regprocedure as signature,
  pg_get_function_identity_arguments(p.oid) as identity_arguments,
  p.proargnames as argument_names,
  p.prosecdef as security_definer,
  has_function_privilege('service_role',p.oid,'EXECUTE') as service_role_can_execute
from pg_proc p join pg_namespace n on n.oid=p.pronamespace
where n.nspname='public' and p.proname in (
  'club_record_stripe_membership_event_for_account',
  'club_record_stripe_commerce_event'
)
order by p.proname,p.oid::regprocedure::text;

-- The 2027-01-12 contract includes both webhook RPCs. A missing commerce RPC
-- with this migration marked applied is catalog drift; a missing marker means
-- the complete migration must be checked before using a function-only repair.
select migration_name,checksum,applied_at
from public.r12_schema_migrations
where migration_name in (
  'supabase/migrations/2027-01-12-two-stripe-merchant-isolation.sql',
  'supabase/migrations/2026-11-05-madhouse-apparel-guest-checkout.sql'
)
order by migration_name;

-- Safe schema prerequisite inventory; values contain no live customer data.
select table_name,column_name,data_type
from information_schema.columns
where table_schema='public' and (
  (table_name='club_payment_attempts' and column_name in ('id','organisation_id','order_id','status','external_amount_minor','stripe_merchant_entity','stripe_account_id','stripe_checkout_session_id','stripe_payment_intent_id','stripe_customer_id'))
  or (table_name='club_orders' and column_name in ('id','organisation_id','currency','status'))
  or (table_name='club_stripe_commerce_events' and column_name in ('provider_event_key','merchant_entity','stripe_account_id','organisation_id','payment_attempt_id','order_id','event_type','provider_occurred_at'))
  or (table_name='club_payments' and column_name in ('id','organisation_id','external_reference','stripe_merchant_entity','stripe_account_id','amount_minor','currency','status','stripe_refunded_minor','stripe_last_refund_at','stripe_dispute_state','stripe_last_dispute_at'))
  or table_name='club_balance_holds'
)
order by table_name,column_name;
