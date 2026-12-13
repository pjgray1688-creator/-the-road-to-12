-- Read-only Production preflight. Run from the approved Production SQL
-- connection. No row is changed by this script.
begin transaction read only;

select current_database() as database_name,
       to_regclass('public.r12_schema_migrations') as migration_ledger,
       to_regclass('public.club_payment_attempts') as payment_attempts,
       to_regclass('public.club_stripe_commerce_events') as commerce_event_ledger,
       to_regclass('public.club_class_bookings') as class_bookings,
       to_regclass('public.club_class_payment_events') as class_payment_event_ledger,
       to_regprocedure('public.club_record_stripe_commerce_event(text,uuid,text,text,text,timestamptz,text,text,text,integer,integer,text,text)') as commerce_reconciler,
       to_regprocedure('public.club_record_class_stripe_event(text,text,uuid,uuid,text,text,integer,text,boolean,timestamptz)') as class_reconciler;

-- Compare the two baseline rows with their reviewed checksums:
-- 2027-01-12-two-stripe-merchant-isolation.sql: f89a058a73cb627720aca3246bae91c3be8a0e33fa08abc1a369b349fcc37c31
-- 2027-01-09-madhouse-class-payments-and-register.sql: 55e2fb75ebb130a6da06ba04c9eb07b235dadc114b42fb36627f75750e5a5fba
-- These checksums establish the baseline expected by the live endpoints.
select migration_name,checksum,source,applied_at
from public.r12_schema_migrations
where migration_name in (
  'supabase/migrations/2027-01-12-two-stripe-merchant-isolation.sql',
  'supabase/migrations/2027-01-09-madhouse-class-payments-and-register.sql',
  'supabase/migrations/2026-12-13-stripe-webhook-classification-ledger.sql'
)
order by migration_name;

-- Inspect only the three attempt references from the observed 42501 failures;
-- no customer identity or payment details are selected.
select id,organisation_id,status,stripe_merchant_entity,stripe_account_id,
       stripe_checkout_session_id,created_at,updated_at
from public.club_payment_attempts
where id in (
  '4c50b723-c928-4e24-8575-1791f47416b8'::uuid,
  '72848e4c-4918-4377-b865-48395faf82bf'::uuid,
  'cf9e83ae-1b49-4757-98a1-35ecff217760'::uuid
)
order by id;

-- Count recent class payment outcomes without exposing customer or booking IDs.
select event_type,payment_method,count(*) as event_count,
       min(occurred_at) as first_event_at,max(occurred_at) as latest_event_at
from public.club_class_payment_events
where occurred_at>=now()-interval '14 days'
  and (event_type like 'checkout.session.%' or event_type='payment_intent.payment_failed')
group by event_type,payment_method
order by event_type,payment_method;

rollback;
