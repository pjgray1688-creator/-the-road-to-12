-- Apply only after the four reviewed forward migrations have each committed.
-- The registration is one atomic operation and never repairs a checksum conflict.
begin;
set local lock_timeout='5s';
set local statement_timeout='30s';

do $preflight$
declare
  v_name text;
  v_sha text;
  v_existing text;
begin
  if to_regclass('public.r12_schema_migrations') is null then
    raise exception 'R12 migration ledger is unavailable';
  end if;
  for v_name,v_sha in
    select * from (values
      ('supabase/migrations/2026-12-14-madhouse-pass-confirmation-venues.sql','90a43021edbbe8424cbb954ce9be7e3bc21cfd333ac03f87f0ce016ba33518c3'),
      ('supabase/migrations/2026-12-14-madhouse-health-screening-documents.sql','cca31bcc2bf4588811c22596980670c17ebc1be0c32cf02157b84d563a909473'),
      ('supabase/migrations/2026-12-15-madhouse-balance-card-split.sql','9b54b0aec0e070a6669ef2381a77b690eb4833c0bd76832e4003479f9ca3e6e3'),
      ('supabase/migrations/2026-12-16-madhouse-repeat-passes-and-card-balance.sql','9be6e538e35ba10f56f48586be358cd6901f06c707a1a0dfbff76ea9d8ed046f')
    ) as expected(migration_name,checksum)
  loop
    select checksum into v_existing from public.r12_schema_migrations where migration_name=v_name;
    if found and v_existing is distinct from v_sha then
      raise exception 'Migration ledger checksum conflict for %',v_name;
    end if;
  end loop;

  if not exists(select 1 from public.club_organisations where slug='madhouse-gym' and active)
     or to_regprocedure('public.club_queue_madhouse_join_welcome()') is null
     or to_regprocedure('public.club_begin_stripe_commerce_split_attempt(uuid,uuid,jsonb,integer,text)') is null
     or to_regprocedure('public.club_get_current_madhouse_health_screening(uuid)') is null
     or to_regprocedure('public.club_record_madhouse_health_screening(uuid,uuid,uuid,uuid,uuid,boolean,boolean,text,text,text)') is null
     or to_regprocedure('public.club_get_my_madhouse_health_documents(uuid,text)') is null
     or to_regprocedure('public.club_attach_madhouse_health_screening_to_join(uuid,uuid)') is null
     or to_regprocedure('public.club_purge_madhouse_health_screenings()') is null
     or to_regprocedure('public.club_withdraw_madhouse_health_answer_storage(uuid)') is null
     or to_regprocedure('public.club_get_my_madhouse_health_screening_status(uuid)') is null
     or to_regprocedure('public.club_list_my_madhouse_repeat_pass_options(uuid)') is null
     or to_regprocedure('public.club_prepare_madhouse_repeat_pass(uuid,uuid,text)') is null
     or to_regprocedure('public.club_begin_madhouse_balance_card_topup(uuid,uuid,integer,text)') is null
     or to_regprocedure('public.club_store_madhouse_balance_card_topup_session(uuid,text,text,text)') is null
     or to_regprocedure('public.club_record_madhouse_balance_card_topup_event(uuid,text,text,text,text,text,integer,integer,text)') is null
     or to_regprocedure('public.club_begin_staff_stripe_commerce_split_attempt(uuid,uuid,uuid,jsonb,integer,text)') is null
     or to_regclass('public.club_balance_card_topup_attempts') is null
     or to_regclass('public.club_balance_card_topup_events') is null then
    raise exception 'Integrated Madhouse migration effects are incomplete';
  end if;

  if not exists (
      select 1 from pg_trigger t join pg_class c on c.oid=t.tgrelid join pg_namespace n on n.oid=c.relnamespace
      where n.nspname='public' and c.relname='club_membership_join_requests'
        and t.tgname='club_madhouse_join_welcome' and not t.tgisinternal
    )
    or position('future_locations' in pg_get_functiondef('public.club_queue_madhouse_join_welcome()'::regprocedure))=0
    or position('club_entitlement_grants' in pg_get_functiondef('public.club_queue_madhouse_join_welcome()'::regprocedure))=0 then
    raise exception 'Pass email venue eligibility is incomplete';
  end if;

  if not (select relrowsecurity from pg_class where oid='public.club_madhouse_health_screening_records'::regclass)
    or has_table_privilege('authenticated','public.club_madhouse_health_screening_records','select')
    or has_table_privilege('authenticated','public.club_madhouse_health_document_access_log','select')
    or has_table_privilege('authenticated','public.club_balance_card_topup_events','select')
    or has_table_privilege('authenticated','public.club_balance_card_topup_attempts','insert')
    or has_table_privilege('authenticated','public.club_balance_card_topup_attempts','update')
    or has_table_privilege('authenticated','public.club_balance_card_topup_attempts','delete')
    or has_function_privilege('anon','public.club_record_madhouse_health_screening(uuid,uuid,uuid,uuid,uuid,boolean,boolean,text,text,text)','execute')
    or has_function_privilege('authenticated','public.club_record_madhouse_health_screening(uuid,uuid,uuid,uuid,uuid,boolean,boolean,text,text,text)','execute')
    or not has_function_privilege('service_role','public.club_record_madhouse_health_screening(uuid,uuid,uuid,uuid,uuid,boolean,boolean,text,text,text)','execute')
    or not has_function_privilege('service_role','public.club_purge_madhouse_health_screenings()','execute')
    or not has_function_privilege('service_role','public.club_record_madhouse_balance_card_topup_event(uuid,text,text,text,text,text,integer,integer,text)','execute')
    or has_function_privilege('authenticated','public.club_record_madhouse_balance_card_topup_event(uuid,text,text,text,text,text,integer,integer,text)','execute') then
    raise exception 'Integrated Madhouse RLS or service-role permissions are incomplete';
  end if;

  if (select provolatile from pg_proc where oid='public.club_list_my_madhouse_repeat_pass_options(uuid)'::regprocedure)='s'
    or position('FOR SHARE' in upper(pg_get_functiondef('public.club_list_my_madhouse_repeat_pass_options(uuid)'::regprocedure)))>0
    or position('V_CUSTOMER.ID' in upper(pg_get_functiondef('public.club_list_my_madhouse_repeat_pass_options(uuid)'::regprocedure)))>0
    or position('V_CUSTOMER.USER_ID IS DISTINCT FROM V_USER' in upper(pg_get_functiondef('public.club_begin_madhouse_balance_card_topup(uuid,uuid,integer,text)'::regprocedure)))=0
    or position('V_CUSTOMER.USER_ID IS NULL' in upper(pg_get_functiondef('public.club_begin_madhouse_balance_card_topup(uuid,uuid,integer,text)'::regprocedure)))=0
    or position('ACCEPTANCE_TEST' in upper(pg_get_functiondef('public.club_list_my_madhouse_repeat_pass_options(uuid)'::regprocedure)))=0
    or position('ACCEPTANCE_TEST' in upper(pg_get_functiondef('public.club_prepare_madhouse_repeat_pass(uuid,uuid,text)'::regprocedure)))=0
    or position('ACCEPTANCE_TEST' in upper(pg_get_functiondef('public.club_begin_madhouse_balance_card_topup(uuid,uuid,integer,text)'::regprocedure)))=0
    or position('ACCEPTANCE_TEST' in upper(pg_get_functiondef('public.club_begin_stripe_commerce_split_attempt(uuid,uuid,jsonb,integer,text)'::regprocedure)))=0
    or position('ACCEPTANCE_TEST' in upper(pg_get_functiondef('public.club_begin_staff_stripe_commerce_split_attempt(uuid,uuid,uuid,jsonb,integer,text)'::regprocedure)))=0
    or position('V_CUSTOMER_FUNDED_AVAILABLE' in upper(pg_get_functiondef('public.club_record_madhouse_balance_card_topup_event(uuid,text,text,text,text,text,integer,integer,text)'::regprocedure)))=0
    or not exists(select 1 from pg_indexes where schemaname='public' and indexname='club_madhouse_repeat_pass_active_idempotency_uq') then
    raise exception 'Repeat pass or Balance runtime-safety corrections are incomplete';
  end if;

  if not has_function_privilege('authenticated','public.club_begin_stripe_commerce_split_attempt(uuid,uuid,jsonb,integer,text)','execute')
    or has_function_privilege('anon','public.club_begin_stripe_commerce_split_attempt(uuid,uuid,jsonb,integer,text)','execute')
    or not has_function_privilege('authenticated','public.club_begin_staff_stripe_commerce_split_attempt(uuid,uuid,uuid,jsonb,integer,text)','execute')
    or has_function_privilege('anon','public.club_begin_staff_stripe_commerce_split_attempt(uuid,uuid,uuid,jsonb,integer,text)','execute') then
    raise exception 'Member or staff Balance/card split permissions are incomplete';
  end if;
end;
$preflight$;

insert into public.r12_schema_migrations(migration_name,checksum,source,note)
values
 ('supabase/migrations/2026-12-14-madhouse-pass-confirmation-venues.sql','90a43021edbbe8424cbb954ce9be7e3bc21cfd333ac03f87f0ce016ba33518c3','manual-sql-editor','Pass confirmation venues from issued gym-access grants'),
 ('supabase/migrations/2026-12-14-madhouse-health-screening-documents.sql','cca31bcc2bf4588811c22596980670c17ebc1be0c32cf02157b84d563a909473','manual-sql-editor','Versioned Madhouse health screening, declaration, secure documents and retention'),
 ('supabase/migrations/2026-12-15-madhouse-balance-card-split.sql','9b54b0aec0e070a6669ef2381a77b690eb4833c0bd76832e4003479f9ca3e6e3','manual-sql-editor','Member Shop Balance plus Products and Services card split'),
 ('supabase/migrations/2026-12-16-madhouse-repeat-passes-and-card-balance.sql','9be6e538e35ba10f56f48586be358cd6901f06c707a1a0dfbff76ea9d8ed046f','manual-sql-editor','Repeat Madhouse passes, safe screening renewal, card top-ups and staff card split')
on conflict(migration_name) do nothing;

do $postflight$
begin
  if (select count(*) from public.r12_schema_migrations where
      (migration_name='supabase/migrations/2026-12-14-madhouse-pass-confirmation-venues.sql' and checksum='90a43021edbbe8424cbb954ce9be7e3bc21cfd333ac03f87f0ce016ba33518c3')
      or (migration_name='supabase/migrations/2026-12-14-madhouse-health-screening-documents.sql' and checksum='cca31bcc2bf4588811c22596980670c17ebc1be0c32cf02157b84d563a909473')
      or (migration_name='supabase/migrations/2026-12-15-madhouse-balance-card-split.sql' and checksum='9b54b0aec0e070a6669ef2381a77b690eb4833c0bd76832e4003479f9ca3e6e3')
      or (migration_name='supabase/migrations/2026-12-16-madhouse-repeat-passes-and-card-balance.sql' and checksum='9be6e538e35ba10f56f48586be358cd6901f06c707a1a0dfbff76ea9d8ed046f'))<>4 then
    raise exception 'Integrated Madhouse ledger registration postflight failed';
  end if;
end;
$postflight$;
commit;
