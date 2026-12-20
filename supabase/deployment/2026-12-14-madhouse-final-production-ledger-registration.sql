-- Register the two already-applied acceptance migrations and the class-booking
-- gate only after confirming their installed effects. Never replay old bodies.
-- Never register or replay historical finance migrations from this transaction.
begin;
set local lock_timeout='5s';
set local statement_timeout='30s';

do $preflight$
declare v_name text; v_sha text;
begin
  if to_regclass('public.r12_schema_migrations') is null then raise exception 'R12 migration ledger is missing'; end if;
  for v_name,v_sha in select * from (values
    ('supabase/migrations/2026-12-03-gocardless-finance-reporting-dates.sql','232cb7aab0acb7ea4de7a71600c1365559536f518553a47d91b003e5d05fc3c3'),
    ('supabase/migrations/2027-03-04-stripe-financial-history-deduplication-safety.sql','31bfc710e04a734073bbd4fab9be28d8a00d1b84394796bb97a946371c74e3b7'),
    ('supabase/migrations/2026-12-15-madhouse-finance-membership-cash-history.sql','ffb3facbaf516e9d186c866967a044b9edba58e6bf49a395165d472a0e17befe'),
    ('supabase/migrations/2026-12-16-madhouse-active-sports-cycle-exceptions.sql','58f10d6030ead4c3c0d2f971377a95c38dd0b1e8f2ff0ef4ced83f6244fe06f3'),
    ('supabase/migrations/2026-12-14-production-madhouse-controlled-acceptance.sql','f835851432c950ef967e855e1c9c8c7a456dbc06d419c570a5ef24c18fc5e286')
  ) as baseline(migration_name,checksum)
  loop
    if not exists(select 1 from public.r12_schema_migrations where migration_name in (v_name,regexp_replace(v_name,'^supabase/migrations/','')) and checksum=v_sha)
       or exists(select 1 from public.r12_schema_migrations where migration_name in (v_name,regexp_replace(v_name,'^supabase/migrations/','')) and checksum is distinct from v_sha) then
      raise exception 'Required Production baseline migration is missing or conflicted: %',v_name;
    end if;
  end loop;

  for v_name,v_sha in select * from (values
    ('supabase/migrations/2026-12-17-madhouse-active-sports-exception-acknowledgement.sql','28f787941f5d1bc091092fe64d1e9cba90e905a12a7464183e2408b769019595'),
    ('supabase/migrations/2026-12-18-production-madhouse-day-pass-acceptance.sql','2cfa04e9abc9e9fc261c058dec2b5c1c714553056ec55e13df4f6f4356726ca4')
  ) as already_applied(migration_name,checksum)
  loop
    if exists(select 1 from public.r12_schema_migrations where migration_name in (v_name,regexp_replace(v_name,'^supabase/migrations/','')) and checksum is distinct from v_sha) then
      raise exception 'Already-applied migration ledger checksum conflict for %',v_name;
    end if;
  end loop;

  for v_name,v_sha in select * from (values
    ('supabase/migrations/2026-12-20-madhouse-class-booking-launch-gate.sql','c58dcbe04a78284565c228135103231d57daeddc55e5da71a55cbea3d19e34cc')
  ) as delta(migration_name,checksum)
  loop
    if exists(select 1 from public.r12_schema_migrations where migration_name in (v_name,regexp_replace(v_name,'^supabase/migrations/','')) and checksum is distinct from v_sha) then
      raise exception 'Class-booking gate migration checksum conflict';
    end if;
  end loop;

  if to_regprocedure('public.club_list_gocardless_finance_transactions(uuid,timestamptz,timestamptz,integer)') is null
     or position('charge_date' in pg_get_functiondef('public.club_list_gocardless_finance_transactions(uuid,timestamptz,timestamptz,integer)'::regprocedure))=0
     or to_regprocedure('public.club_list_stripe_finance_transactions(uuid,timestamptz,timestamptz,integer)') is null
     or position('source_duplicate' in pg_get_functiondef('public.club_list_stripe_finance_transactions(uuid,timestamptz,timestamptz,integer)'::regprocedure))=0
     or to_regprocedure('public.club_list_finance_membership_cash_receipts_secure(uuid,timestamptz,timestamptz,uuid,integer)') is null
     or to_regprocedure('public.club_acknowledge_active_sports_stock_action(uuid,text)') is null
     or to_regclass('public.club_madhouse_day_pass_acceptance_window') is null
     or to_regprocedure('public.club_madhouse_day_pass_acceptance_allowed(uuid,uuid,uuid)') is null
     or to_regprocedure('public.club_refresh_holder_access_projection()') is null
     or to_regprocedure('public.club_refresh_grant_access_projection()') is null
     or to_regprocedure('public.club_ensure_person_access_credentials(uuid,uuid)') is null
     or to_regprocedure('public.club_ensure_person_access_credentials_acceptance_base(uuid,uuid)') is null
     or to_regprocedure('public.club_guard_madhouse_acceptance_access_credential()') is null
     or not exists(select 1 from pg_trigger where tgrelid='public.club_access_credentials'::regclass and tgname='club_guard_madhouse_acceptance_access_credential' and tgfoid='public.club_guard_madhouse_acceptance_access_credential()'::regprocedure and not tgisinternal)
     or regexp_count(pg_get_functiondef('public.club_refresh_holder_access_projection()'::regprocedure),'perform[[:space:]]+public\.club_ensure_person_access_credentials\(r\.organisation_id,r\.id\);')<>1
     or regexp_count(pg_get_functiondef('public.club_refresh_grant_access_projection()'::regprocedure),'perform[[:space:]]+public\.club_ensure_person_access_credentials\(r\.organisation_id,r\.id\);')<>1
     or position('c.acceptance_test' in pg_get_functiondef('public.club_ensure_person_access_credentials(uuid,uuid)'::regprocedure))=0
     or position('synthetic_acceptance_test' in pg_get_functiondef('public.club_ensure_person_access_credentials(uuid,uuid)'::regprocedure))=0
     or regexp_count(pg_get_functiondef('public.club_ensure_person_access_credentials(uuid,uuid)'::regprocedure),'''pin''[[:space:]]*,[[:space:]]*null')<>1
     or regexp_count(pg_get_functiondef('public.club_ensure_person_access_credentials(uuid,uuid)'::regprocedure),'''qrToken''[[:space:]]*,[[:space:]]*null')<>1
     or regexp_count(pg_get_functiondef('public.club_ensure_person_access_credentials(uuid,uuid)'::regprocedure),'''pinCredentialId''[[:space:]]*,[[:space:]]*null')<>1
     or regexp_count(pg_get_functiondef('public.club_ensure_person_access_credentials(uuid,uuid)'::regprocedure),'''qrCredentialId''[[:space:]]*,[[:space:]]*null')<>1
     or position('club_ensure_person_access_credentials_acceptance_base(p_organisation_id,p_customer_id)' in pg_get_functiondef('public.club_ensure_person_access_credentials(uuid,uuid)'::regprocedure))=0
     or has_function_privilege('anon','public.club_ensure_person_access_credentials(uuid,uuid)','execute')
     or has_function_privilege('authenticated','public.club_ensure_person_access_credentials(uuid,uuid)','execute')
     or has_function_privilege('anon','public.club_ensure_person_access_credentials_acceptance_base(uuid,uuid)','execute')
     or has_function_privilege('authenticated','public.club_ensure_person_access_credentials_acceptance_base(uuid,uuid)','execute')
     or position('c.acceptance_test' in pg_get_functiondef('public.club_guard_madhouse_acceptance_access_credential()'::regprocedure))=0
     or position('Synthetic acceptance members cannot receive physical access credentials' in pg_get_functiondef('public.club_guard_madhouse_acceptance_access_credential()'::regprocedure))=0
     or has_function_privilege('anon','public.club_guard_madhouse_acceptance_access_credential()','execute')
     or has_function_privilege('authenticated','public.club_guard_madhouse_acceptance_access_credential()','execute')
     or to_regclass('public.club_customer_class_booking_controls') is null
     or to_regprocedure('public.club_customer_class_booking_is_enabled(uuid)') is null
     or to_regprocedure('public.club_enforce_customer_class_booking_gate()') is null
     or not exists(select 1 from public.club_customer_class_booking_controls where organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb' and customer_booking_enabled=false)
     or not coalesce((select relrowsecurity from pg_class where oid='public.club_customer_class_booking_controls'::regclass),false)
     or has_table_privilege('authenticated','public.club_customer_class_booking_controls','select')
     or has_table_privilege('authenticated','public.club_customer_class_booking_controls','update')
     or has_function_privilege('anon','public.club_customer_class_booking_is_enabled(uuid)','execute')
     or has_function_privilege('authenticated','public.club_customer_class_booking_is_enabled(uuid)','execute')
     or position('club_customer_class_booking_is_enabled(new.organisation_id)' in pg_get_functiondef('public.club_enforce_customer_class_booking_gate()'::regprocedure))=0
     or position('Class booking coming soon.' in pg_get_functiondef('public.club_enforce_customer_class_booking_gate()'::regprocedure))=0
     or not exists(select 1 from pg_trigger where tgrelid='public.club_class_bookings'::regclass and tgname='club_customer_class_booking_gate' and tgfoid='public.club_enforce_customer_class_booking_gate()'::regprocedure and not tgisinternal and tgenabled in ('O','A')) then
    raise exception 'Required baseline finance or delta migration effects are not installed';
  end if;
  if (select member_joinable from public.club_organisations where id='fa44592a-1593-4ad3-a621-63a4a4bcbceb')
     or (select enabled or campaign_enabled from public.club_madhouse_acceptance_control where organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb')
     or (select enabled from public.club_madhouse_day_pass_acceptance_window where organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb') then
    raise exception 'A joining or invitation gate is unexpectedly open';
  end if;
end;
$preflight$;

insert into public.r12_schema_migrations(migration_name,checksum,source,note) values
  ('supabase/migrations/2026-12-17-madhouse-active-sports-exception-acknowledgement.sql','28f787941f5d1bc091092fe64d1e9cba90e905a12a7464183e2408b769019595','manual-supabase-sql-editor','Auditable acknowledgement of Active Sports stock exceptions'),
  ('supabase/migrations/2026-12-18-production-madhouse-day-pass-acceptance.sql','2cfa04e9abc9e9fc261c058dec2b5c1c714553056ec55e13df4f6f4356726ca4','manual-supabase-sql-editor','Closed-by-default one-recipient Day Pass acceptance and synthetic access guards'),
  ('supabase/migrations/2026-12-20-madhouse-class-booking-launch-gate.sql','c58dcbe04a78284565c228135103231d57daeddc55e5da71a55cbea3d19e34cc','manual-supabase-sql-editor','Closed-by-default customer class booking launch gate')
on conflict(migration_name) do nothing;

do $postflight$
begin
  if not exists(select 1 from public.r12_schema_migrations where migration_name='supabase/migrations/2026-12-17-madhouse-active-sports-exception-acknowledgement.sql' and checksum='28f787941f5d1bc091092fe64d1e9cba90e905a12a7464183e2408b769019595')
     or not exists(select 1 from public.r12_schema_migrations where migration_name='supabase/migrations/2026-12-18-production-madhouse-day-pass-acceptance.sql' and checksum='2cfa04e9abc9e9fc261c058dec2b5c1c714553056ec55e13df4f6f4356726ca4')
     or not exists(select 1 from public.r12_schema_migrations where migration_name='supabase/migrations/2026-12-20-madhouse-class-booking-launch-gate.sql' and checksum='c58dcbe04a78284565c228135103231d57daeddc55e5da71a55cbea3d19e34cc') then
    raise exception 'One or more delta migration registrations are missing';
  end if;
end;
$postflight$;

select migration_name,checksum,source,applied_at,note
from public.r12_schema_migrations
where migration_name in (
  'supabase/migrations/2026-12-17-madhouse-active-sports-exception-acknowledgement.sql',
  'supabase/migrations/2026-12-18-production-madhouse-day-pass-acceptance.sql',
  'supabase/migrations/2026-12-20-madhouse-class-booking-launch-gate.sql'
)
order by migration_name;
commit;
