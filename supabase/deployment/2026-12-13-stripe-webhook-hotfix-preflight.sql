-- READ-ONLY Production Stripe webhook preflight. Run this complete block in
-- the Production Supabase SQL Editor. It makes no schema or data changes.
begin transaction read only;

-- 1. Target and required database objects. Stop if required objects are NULL.
select current_database() as database_name,
       current_user as sql_editor_role,
       to_regclass('public.r12_schema_migrations') as migration_ledger,
       to_regclass('public.club_payment_attempts') as payment_attempts,
       to_regclass('public.club_orders') as orders,
       to_regclass('public.club_stripe_commerce_events') as commerce_event_ledger,
       to_regclass('public.club_stripe_membership_events') as franchise_membership_event_ledger,
       to_regclass('public.club_class_bookings') as class_bookings,
       to_regclass('public.club_class_payment_events') as class_payment_event_ledger,
       to_regprocedure('public.club_record_stripe_commerce_event(text,uuid,text,text,text,timestamptz,text,text,text,integer,integer,text,text)') as commerce_reconciler,
       to_regprocedure('public.club_record_class_stripe_event(text,text,uuid,uuid,text,text,integer,text,boolean,timestamptz)') as class_reconciler,
       to_regprocedure('public.club_record_stripe_membership_event_for_account(uuid,integer,text,text,timestamptz,text,text,text,text,text,text,integer,text,text,text,timestamptz,timestamptz,text,text)') as franchise_reconciler,
       to_regclass('public.club_stripe_webhook_classifications') as hotfix_classification_ledger,
       to_regprocedure('public.club_record_stripe_webhook_classification(text,text,text,text,text,text,text,uuid,timestamptz,text,integer)') as hotfix_classification_rpc;

-- 2. Applied migration ledger. Compare each actual checksum with expected_checksum.
-- Any baseline mismatch or a hotfix row with a different checksum is a stop.
with expected(migration_name,expected_checksum,purpose) as (values
  ('supabase/migrations/2027-01-12-two-stripe-merchant-isolation.sql','f89a058a73cb627720aca3246bae91c3be8a0e33fa08abc1a369b349fcc37c31','Commerce merchant/account isolation'),
  ('supabase/migrations/2027-01-09-madhouse-class-payments-and-register.sql','55e2fb75ebb130a6da06ba04c9eb07b235dadc114b42fb36627f75750e5a5fba','Classes payment reconciler'),
  ('supabase/migrations/2027-01-11-stripe-membership-subscriptions.sql','e09936d8991e337d65aa1ac4cbbaa56fbe25c088f9d9be0b1b706a8da8602f9e','Franchise membership event ledger'),
  ('supabase/migrations/2026-12-13-stripe-webhook-classification-ledger.sql','dc8c856d2cfb14b486bb5399a42c9cf2ed31d227b95f8d7eb4eda3c7ca1a64de','Proposed hotfix migration; expected absent before release')
)
select e.migration_name,e.purpose,e.expected_checksum,l.checksum as installed_checksum,
       l.source,l.applied_at,
       case when l.migration_name is null then 'ABSENT'
            when l.checksum=e.expected_checksum then 'MATCH'
            else 'CHECKSUM_MISMATCH_STOP' end as ledger_result
from expected e
left join public.r12_schema_migrations l using(migration_name)
order by e.migration_name;

-- 3. Existing webhook RPC permissions: only service_role should execute.
select 'Commerce' as endpoint,
       has_function_privilege('anon',to_regprocedure('public.club_record_stripe_commerce_event(text,uuid,text,text,text,timestamptz,text,text,text,integer,integer,text,text)'),'EXECUTE') as anon_execute,
       has_function_privilege('authenticated',to_regprocedure('public.club_record_stripe_commerce_event(text,uuid,text,text,text,timestamptz,text,text,text,integer,integer,text,text)'),'EXECUTE') as authenticated_execute,
       has_function_privilege('service_role',to_regprocedure('public.club_record_stripe_commerce_event(text,uuid,text,text,text,timestamptz,text,text,text,integer,integer,text,text)'),'EXECUTE') as service_role_execute
union all
select 'Classes',
       has_function_privilege('anon',to_regprocedure('public.club_record_class_stripe_event(text,text,uuid,uuid,text,text,integer,text,boolean,timestamptz)'),'EXECUTE'),
       has_function_privilege('authenticated',to_regprocedure('public.club_record_class_stripe_event(text,text,uuid,uuid,text,text,integer,text,boolean,timestamptz)'),'EXECUTE'),
       has_function_privilege('service_role',to_regprocedure('public.club_record_class_stripe_event(text,text,uuid,uuid,text,text,integer,text,boolean,timestamptz)'),'EXECUTE')
union all
select 'Franchise',
       has_function_privilege('anon',to_regprocedure('public.club_record_stripe_membership_event_for_account(uuid,integer,text,text,timestamptz,text,text,text,text,text,text,integer,text,text,text,timestamptz,timestamptz,text,text)'),'EXECUTE'),
       has_function_privilege('authenticated',to_regprocedure('public.club_record_stripe_membership_event_for_account(uuid,integer,text,text,timestamptz,text,text,text,text,text,text,integer,text,text,text,timestamptz,timestamptz,text,text)'),'EXECUTE'),
       has_function_privilege('service_role',to_regprocedure('public.club_record_stripe_membership_event_for_account(uuid,integer,text,text,timestamptz,text,text,text,text,text,text,integer,text,text,text,timestamptz,timestamptz,text,text)'),'EXECUTE');

-- 4. The exact three failed Commerce attempts and whether their signed events
-- were already durably recorded. No customer names, emails, or card data read.
with incident(event_id,attempt_id,event_type) as (values
  ('evt_1UiYKKHDl66pSnGPb5SNY36z','4c50b723-c928-4e24-8575-1791f47416b8'::uuid,'checkout.session.expired'),
  ('evt_1UiZ09HDl66pSnGPnJPiTyzr','72848e4c-4918-4377-b865-48395faf82bf'::uuid,'checkout.session.expired'),
  ('evt_1UiZkDHDl66pSnGPfes0ZmgJ','cf9e83ae-1b49-4757-98a1-35ecff217760'::uuid,'checkout.session.expired')
)
select i.event_id,i.event_type,i.attempt_id,
       a.status as attempt_status,a.stripe_merchant_entity as attempt_merchant_entity,
       a.stripe_account_id as attempt_stripe_account_id,
       a.stripe_checkout_session_id,
       a.external_amount_minor,a.updated_at as attempt_updated_at,
       o.status as order_status,o.currency as order_currency,
       ce.merchant_entity as recorded_event_merchant,ce.stripe_account_id as recorded_event_account,
       ce.event_type as recorded_event_type,ce.provider_occurred_at as recorded_event_at,
       case when ce.provider_event_key is not null then 'RECORDED'
            when a.id is null then 'ATTEMPT_MISSING'
            when a.stripe_merchant_entity is distinct from 'madhouse_products_services' then 'ATTEMPT_MERCHANT_MISMATCH'
            else 'EVENT_NOT_RECORDED_OR_ACCOUNT_MISMATCH' end as observed_state
from incident i
left join public.club_payment_attempts a on a.id=i.attempt_id
left join public.club_orders o on o.id=a.order_id and o.organisation_id=a.organisation_id
left join public.club_stripe_commerce_events ce on ce.provider_event_key=i.event_id
order by i.event_id;

-- Products & Services account IDs recorded by prior signed Commerce events;
-- compare with the account bound to each failed attempt above.
select stripe_account_id,count(*) as recorded_events,
       min(provider_occurred_at) as first_event_at,max(provider_occurred_at) as latest_event_at
from public.club_stripe_commerce_events
where merchant_entity='madhouse_products_services'
  and provider_occurred_at>=now()-interval '90 days'
group by stripe_account_id
order by latest_event_at desc;

-- 5. Recent durable webhook-processing state (counts only, no member data).
select 'Franchise' as endpoint,event_type,count(*) as recorded_events,
       min(provider_occurred_at) as earliest_event,max(provider_occurred_at) as latest_event
from public.club_stripe_membership_events
where provider_occurred_at>=now()-interval '14 days'
group by event_type
union all
select 'Products & Services Commerce',event_type,count(*),
       min(provider_occurred_at),max(provider_occurred_at)
from public.club_stripe_commerce_events
where provider_occurred_at>=now()-interval '14 days'
group by event_type
union all
select 'Products & Services Classes',event_type,count(*),
       min(occurred_at),max(occurred_at)
from public.club_class_payment_events
where occurred_at>=now()-interval '14 days' and payment_method='stripe'
group by event_type
order by endpoint,event_type;

rollback;
