-- Read-only comparison against Production at release baseline 3dfa186.
-- Baseline migrations below are verified only; they are never offered for apply.
-- The two successful acceptance migrations are verified as already applied.
-- Only the class-booking gate is an apply candidate.
do $preflight$
begin
  if to_regclass('public.r12_schema_migrations') is null then
    raise exception 'R12 migration ledger is missing';
  end if;
end;
$preflight$;

with expected(migration_name,checksum,release_role) as (values
  ('supabase/migrations/2026-12-03-gocardless-finance-reporting-dates.sql','232cb7aab0acb7ea4de7a71600c1365559536f518553a47d91b003e5d05fc3c3','BASELINE_VERIFY'),
  ('supabase/migrations/2027-03-04-stripe-financial-history-deduplication-safety.sql','31bfc710e04a734073bbd4fab9be28d8a00d1b84394796bb97a946371c74e3b7','BASELINE_VERIFY'),
  ('supabase/migrations/2026-12-15-madhouse-finance-membership-cash-history.sql','ffb3facbaf516e9d186c866967a044b9edba58e6bf49a395165d472a0e17befe','BASELINE_VERIFY'),
  ('supabase/migrations/2026-12-16-madhouse-active-sports-cycle-exceptions.sql','58f10d6030ead4c3c0d2f971377a95c38dd0b1e8f2ff0ef4ced83f6244fe06f3','BASELINE_VERIFY'),
  ('supabase/migrations/2026-12-14-production-madhouse-controlled-acceptance.sql','f835851432c950ef967e855e1c9c8c7a456dbc06d419c570a5ef24c18fc5e286','BASELINE_VERIFY'),
  ('supabase/migrations/2026-12-17-madhouse-active-sports-exception-acknowledgement.sql','28f787941f5d1bc091092fe64d1e9cba90e905a12a7464183e2408b769019595','APPLIED_VERIFY'),
  ('supabase/migrations/2026-12-18-production-madhouse-day-pass-acceptance.sql','2cfa04e9abc9e9fc261c058dec2b5c1c714553056ec55e13df4f6f4356726ca4','APPLIED_VERIFY'),
  ('supabase/migrations/2026-12-20-madhouse-class-booking-launch-gate.sql','c58dcbe04a78284565c228135103231d57daeddc55e5da71a55cbea3d19e34cc','DELTA_CANDIDATE')
), checks(category,item,result,details) as (
  select e.release_role,e.migration_name,
    case when exists(select 1 from public.r12_schema_migrations m where m.migration_name in (e.migration_name,regexp_replace(e.migration_name,'^supabase/migrations/','')) and m.checksum is distinct from e.checksum)
      then case when e.release_role='BASELINE_VERIFY' then 'BASELINE_CHECKSUM_CONFLICT_STOP' else 'CHECKSUM_CONFLICT_STOP' end
      when exists(select 1 from public.r12_schema_migrations m where m.migration_name in (e.migration_name,regexp_replace(e.migration_name,'^supabase/migrations/','')) and m.checksum=e.checksum)
      then case when e.release_role='BASELINE_VERIFY' then 'BASELINE_VERIFIED' when e.release_role='APPLIED_VERIFY' then 'ALREADY_APPLIED_LEDGER_VERIFIED' else 'REGISTERED_MATCH' end
      when e.release_role='BASELINE_VERIFY' then 'BASELINE_MISSING_STOP'
      when e.release_role='APPLIED_VERIFY' then 'APPLIED_LEDGER_MISSING_REGISTRATION_REQUIRED'
      else 'NOT_REGISTERED_APPLY_ONLY_AFTER_REVIEW' end,
    'expected sha256='||e.checksum
  from expected e
  union all
  select 'DATABASE_PREREQUISITE',p.item,case when p.present then 'PRESENT' else 'MISSING_STOP' end,p.details
  from (values
    ('Madhouse tenant and join catalogue',to_regclass('public.club_organisations') is not null and to_regclass('public.club_products') is not null and to_regclass('public.club_product_entitlements') is not null,'Existing Madhouse tenant, catalogue and entitlement schema'),
    ('existing-member activation and delivery',to_regclass('public.club_madhouse_member_activation_invitations') is not null and to_regprocedure('public.club_get_madhouse_member_activation_delivery_context(uuid)') is not null and to_regprocedure('public.club_redeem_madhouse_member_activation_invitation(uuid,text)') is not null,'Current invitation OTP, worker delivery and secure membership claim'),
    ('Stripe joining fulfilment',to_regprocedure('public.club_start_membership_joining(uuid,uuid,uuid,text,text,text,text,date,text,text,text,text,text,text,boolean,boolean,boolean,text,text)') is not null and to_regprocedure('public.club_activate_verified_stripe_join(uuid)') is not null,'Current authoritative join and signed webhook fulfilment functions'),
    ('GoCardless and Stripe finance corrections',to_regprocedure('public.club_list_gocardless_finance_transactions(uuid,timestamptz,timestamptz,integer)') is not null and to_regprocedure('public.club_list_stripe_finance_transactions(uuid,timestamptz,timestamptz,integer)') is not null and position('charge_date' in pg_get_functiondef('public.club_list_gocardless_finance_transactions(uuid,timestamptz,timestamptz,integer)'::regprocedure))>0 and position('source_duplicate' in pg_get_functiondef('public.club_list_stripe_finance_transactions(uuid,timestamptz,timestamptz,integer)'::regprocedure))>0,'Verify actual GoCardless charge dates and Stripe duplicate recognition; never replay their historical migrations'),
    ('cash-history Finance correction',to_regprocedure('public.club_list_finance_membership_cash_receipts_secure(uuid,timestamptz,timestamptz,uuid,integer)') is not null,'Existing cash-history report is a Production baseline dependency'),
    ('Active Sports cycle prerequisite',to_regprocedure('public.club_rollover_active_sports_cycle(timestamptz)') is not null and to_regclass('public.club_active_sports_stock_actions') is not null,'Required before the new acknowledgement migration'),
    ('controlled acceptance prerequisite',to_regclass('public.club_madhouse_acceptance_control') is not null and to_regclass('public.club_madhouse_acceptance_recipients') is not null,'Existing two-recipient invitation acceptance remains separate'),
    ('Madhouse class booking schema',to_regclass('public.club_class_bookings') is not null and exists(select 1 from information_schema.columns where table_schema='public' and table_name='club_class_bookings' and column_name='organisation_id'),'Only new reservation inserts receive the Madhouse launch restriction')
  ) as p(item,present,details)
)
select category,item,result,details from checks order by category,item;
