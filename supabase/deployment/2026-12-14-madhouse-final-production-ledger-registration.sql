-- Run only after the ordered migration files marked NOT_REGISTERED have been applied and the
-- separate read-only postflight returned all checks as true. This registers
-- installed schema; it does not apply or rerun any migration.
begin;
set local lock_timeout='5s';
set local statement_timeout='30s';

do $preflight$
declare v_name text; v_sha text; v_existing text;
begin
  if to_regclass('public.r12_schema_migrations') is null then
    raise exception 'R12 migration ledger is missing';
  end if;
  for v_name,v_sha in select * from (values
    ('supabase/migrations/2026-12-14-madhouse-finance-classification-acceptance.sql','01e544440208115495302164783f24a6dd837b3412a7f60308f752a374b6e91a'),
    ('supabase/migrations/2026-12-15-madhouse-finance-actual-transaction-dates.sql','905461ca421438069729e1c85cea8dae65d91cf956ec0887266351715e38e088'),
    ('supabase/migrations/2026-12-15-madhouse-finance-membership-cash-history.sql','ffb3facbaf516e9d186c866967a044b9edba58e6bf49a395165d472a0e17befe'),
    ('supabase/migrations/2026-12-14-madhouse-system-administrator-database-guard.sql','987ccd4d2f4ffb53b17c67ae28352ebaec591a4f1b003d8538f7d479c6b50251'),
    ('supabase/migrations/2026-12-15-madhouse-price-match-workflow.sql','31a987829d1b387cf5c1a43195a562299ecd4d7a42c46eb24fd3c8e65c555357'),
    ('supabase/migrations/2026-12-16-madhouse-active-sports-cycle-exceptions.sql','58f10d6030ead4c3c0d2f971377a95c38dd0b1e8f2ff0ef4ced83f6244fe06f3'),
    ('supabase/migrations/2026-12-17-madhouse-active-sports-exception-acknowledgement.sql','28f787941f5d1bc091092fe64d1e9cba90e905a12a7464183e2408b769019595'),
    ('supabase/migrations/2026-12-14-madhouse-pass-confirmation-venues.sql','90a43021edbbe8424cbb954ce9be7e3bc21cfd333ac03f87f0ce016ba33518c3'),
    ('supabase/migrations/2026-12-14-madhouse-health-screening-documents.sql','cca31bcc2bf4588811c22596980670c17ebc1be0c32cf02157b84d563a909473'),
    ('supabase/migrations/2026-12-15-madhouse-balance-card-split.sql','9b54b0aec0e070a6669ef2381a77b690eb4833c0bd76832e4003479f9ca3e6e3'),
    ('supabase/migrations/2026-12-16-madhouse-repeat-passes-and-card-balance.sql','9be6e538e35ba10f56f48586be358cd6901f06c707a1a0dfbff76ea9d8ed046f'),
    ('supabase/migrations/2026-12-14-production-madhouse-controlled-acceptance.sql','f835851432c950ef967e855e1c9c8c7a456dbc06d419c570a5ef24c18fc5e286'),
    ('supabase/migrations/2026-12-18-production-madhouse-day-pass-acceptance.sql','6410b1a0bb5ea0b5941e1f62847a816c9357c4a1c98068ee8f94413a37ee0611')
  ) as expected(migration_name,checksum)
  loop
    for v_existing in select checksum from public.r12_schema_migrations
      where migration_name in (v_name,regexp_replace(v_name,'^supabase/migrations/',''))
    loop
      if v_existing is distinct from v_sha then
        raise exception 'Migration checksum conflict for %',v_name;
      end if;
    end loop;
  end loop;

  if to_regclass('public.club_madhouse_acceptance_control') is null
    or to_regclass('public.club_madhouse_acceptance_recipients') is null
    or to_regprocedure('public.club_queue_madhouse_join_welcome()') is null
    or to_regprocedure('public.club_get_current_madhouse_health_screening(uuid)') is null
    or to_regprocedure('public.club_record_madhouse_health_screening(uuid,uuid,uuid,uuid,uuid,boolean,boolean,text,text,text)') is null
    or to_regprocedure('public.club_purge_madhouse_health_screenings()') is null
    or to_regprocedure('public.club_begin_stripe_commerce_split_attempt(uuid,uuid,jsonb,integer,text)') is null
    or to_regprocedure('public.club_begin_staff_stripe_commerce_split_attempt(uuid,uuid,uuid,jsonb,integer,text)') is null
    or to_regprocedure('public.club_prepare_madhouse_repeat_pass(uuid,uuid,text)') is null
    or to_regprocedure('public.club_begin_madhouse_balance_card_topup(uuid,uuid,integer,text)') is null
    or to_regprocedure('public.club_list_finance_reconciliation(uuid,timestamptz,timestamptz,uuid)') is null
    or to_regprocedure('public.club_list_finance_commerce_category_report_secure(uuid,timestamptz,timestamptz,uuid)') is null
    or to_regprocedure('public.club_list_finance_madhouse_balance_secure(uuid,timestamptz,timestamptz)') is null
    or to_regprocedure('public.club_list_stripe_finance_transactions(uuid,timestamptz,timestamptz,integer)') is null
    or to_regprocedure('public.club_list_gocardless_finance_transactions(uuid,timestamptz,timestamptz,integer)') is null
    or to_regprocedure('public.club_madhouse_system_administrator_allowed(uuid,uuid)') is null
    or to_regprocedure('public.club_begin_price_match_checkout(uuid,uuid,text)') is null
    or to_regprocedure('public.club_rollover_active_sports_cycle(timestamptz)') is null
    or to_regprocedure('public.club_acknowledge_active_sports_stock_action(uuid,text)') is null
    or to_regclass('public.club_madhouse_day_pass_acceptance_window') is null
    or to_regprocedure('public.club_madhouse_day_pass_acceptance_allowed(uuid,uuid,uuid)') is null then
    raise exception 'Final Madhouse release schema postflight is incomplete';
  end if;

  -- The synthetic acceptance migration must be present as an enforced database
  -- boundary, not merely as a disabled control row. These checks ensure the
  -- marker columns and all three no-access/no-billing guards survived deploy.
  if not exists(select 1 from information_schema.columns
      where table_schema='public' and table_name='club_customers' and column_name='acceptance_test')
    or not exists(select 1 from information_schema.columns
      where table_schema='public' and table_name='club_memberships' and column_name='acceptance_test')
    or to_regprocedure('public.club_guard_madhouse_acceptance_customer()') is null
    or to_regprocedure('public.club_guard_madhouse_acceptance_membership()') is null
    or to_regprocedure('public.club_guard_madhouse_acceptance_entitlement()') is null
    or not exists(select 1 from pg_trigger where tgrelid='public.club_customers'::regclass
      and tgname='club_guard_madhouse_acceptance_customer' and not tgisinternal)
    or not exists(select 1 from pg_trigger where tgrelid='public.club_memberships'::regclass
      and tgname='club_guard_madhouse_acceptance_membership' and not tgisinternal)
    or not exists(select 1 from pg_trigger where tgrelid='public.club_entitlement_grants'::regclass
      and tgname='club_guard_madhouse_acceptance_entitlement' and not tgisinternal) then
    raise exception 'Synthetic acceptance safeguards are incomplete';
  end if;

  if not (select not enabled and expires_at is null and not campaign_enabled
      from public.club_madhouse_acceptance_control
      where organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb') then
    raise exception 'Controlled member acceptance gate must remain disabled';
  end if;
  if (select member_joinable from public.club_organisations where id='fa44592a-1593-4ad3-a621-63a4a4bcbceb')
    or not (select not enabled and expires_at is null from public.club_madhouse_day_pass_acceptance_window where organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb') then
    raise exception 'General joining and the Day Pass acceptance window must remain disabled';
  end if;
  if not (select relrowsecurity from pg_class where oid='public.club_madhouse_health_screening_records'::regclass)
    or has_table_privilege('authenticated','public.club_madhouse_health_screening_records','select')
    or has_table_privilege('authenticated','public.club_madhouse_health_document_access_log','select')
    or has_table_privilege('authenticated','public.club_balance_card_topup_events','select') then
    raise exception 'Sensitive health or Balance tables have unsafe direct grants';
  end if;
  if has_function_privilege('anon',to_regprocedure('public.club_get_madhouse_member_activation_delivery_context(uuid)'),'execute')
    or has_function_privilege('authenticated',to_regprocedure('public.club_get_madhouse_member_activation_delivery_context(uuid)'),'execute')
    or not has_function_privilege('service_role',to_regprocedure('public.club_get_madhouse_member_activation_delivery_context(uuid)'),'execute') then
    raise exception 'Controlled activation delivery context must remain service-role-only';
  end if;
end;
$preflight$;

insert into public.r12_schema_migrations(migration_name,checksum,source,note)
values
  ('supabase/migrations/2026-12-14-madhouse-finance-classification-acceptance.sql','01e544440208115495302164783f24a6dd837b3412a7f60308f752a374b6e91a','manual-supabase-sql-editor','Madhouse finance classification and secure reporting'),
  ('supabase/migrations/2026-12-15-madhouse-finance-actual-transaction-dates.sql','905461ca421438069729e1c85cea8dae65d91cf956ec0887266351715e38e088','manual-supabase-sql-editor','Finance reporting uses provider receipt and charge dates'),
  ('supabase/migrations/2026-12-15-madhouse-finance-membership-cash-history.sql','ffb3facbaf516e9d186c866967a044b9edba58e6bf49a395165d472a0e17befe','manual-supabase-sql-editor','Report settled cash membership obligation payments using canonical Finance semantics'),
  ('supabase/migrations/2026-12-14-madhouse-system-administrator-database-guard.sql','987ccd4d2f4ffb53b17c67ae28352ebaec591a4f1b003d8538f7d479c6b50251','manual-supabase-sql-editor','Tenant-scoped Madhouse system-administrator authorization'),
  ('supabase/migrations/2026-12-15-madhouse-price-match-workflow.sql','31a987829d1b387cf5c1a43195a562299ecd4d7a42c46eb24fd3c8e65c555357','manual-supabase-sql-editor','Audited price-match requests and member checkout'),
  ('supabase/migrations/2026-12-16-madhouse-active-sports-cycle-exceptions.sql','58f10d6030ead4c3c0d2f971377a95c38dd0b1e8f2ff0ef4ced83f6244fe06f3','manual-supabase-sql-editor','Active Sports cycle rollover and manually sourced stock exceptions'),
  ('supabase/migrations/2026-12-17-madhouse-active-sports-exception-acknowledgement.sql','28f787941f5d1bc091092fe64d1e9cba90e905a12a7464183e2408b769019595','manual-supabase-sql-editor','Auditable staff acknowledgement while supplier exceptions remain open'),
  ('supabase/migrations/2026-12-14-madhouse-pass-confirmation-venues.sql','90a43021edbbe8424cbb954ce9be7e3bc21cfd333ac03f87f0ce016ba33518c3','manual-supabase-sql-editor','Pass confirmation venue scope from issued entitlements'),
  ('supabase/migrations/2026-12-14-madhouse-health-screening-documents.sql','cca31bcc2bf4588811c22596980670c17ebc1be0c32cf02157b84d563a909473','manual-supabase-sql-editor','Versioned screening, secure documents and retention'),
  ('supabase/migrations/2026-12-15-madhouse-balance-card-split.sql','9b54b0aec0e070a6669ef2381a77b690eb4833c0bd76832e4003479f9ca3e6e3','manual-supabase-sql-editor','Member Balance and Products and Services card split'),
  ('supabase/migrations/2026-12-16-madhouse-repeat-passes-and-card-balance.sql','9be6e538e35ba10f56f48586be358cd6901f06c707a1a0dfbff76ea9d8ed046f','manual-supabase-sql-editor','Repeat passes, card top-ups and staff card split'),
  ('supabase/migrations/2026-12-14-production-madhouse-controlled-acceptance.sql','f835851432c950ef967e855e1c9c8c7a456dbc06d419c570a5ef24c18fc5e286','manual-supabase-sql-editor','Disabled-by-default synthetic member acceptance safeguards'),
  ('supabase/migrations/2026-12-18-production-madhouse-day-pass-acceptance.sql','6410b1a0bb5ea0b5941e1f62847a816c9357c4a1c98068ee8f94413a37ee0611','manual-supabase-sql-editor','One-person £5 Day Pass acceptance with closed-by-default Production route and access safeguards')
on conflict (migration_name) do nothing;

do $postflight$
declare v_name text; v_sha text;
begin
  for v_name,v_sha in select * from (values
    ('supabase/migrations/2026-12-14-madhouse-finance-classification-acceptance.sql','01e544440208115495302164783f24a6dd837b3412a7f60308f752a374b6e91a'),
    ('supabase/migrations/2026-12-15-madhouse-finance-actual-transaction-dates.sql','905461ca421438069729e1c85cea8dae65d91cf956ec0887266351715e38e088'),
    ('supabase/migrations/2026-12-15-madhouse-finance-membership-cash-history.sql','ffb3facbaf516e9d186c866967a044b9edba58e6bf49a395165d472a0e17befe'),
    ('supabase/migrations/2026-12-14-madhouse-system-administrator-database-guard.sql','987ccd4d2f4ffb53b17c67ae28352ebaec591a4f1b003d8538f7d479c6b50251'),
    ('supabase/migrations/2026-12-15-madhouse-price-match-workflow.sql','31a987829d1b387cf5c1a43195a562299ecd4d7a42c46eb24fd3c8e65c555357'),
    ('supabase/migrations/2026-12-16-madhouse-active-sports-cycle-exceptions.sql','58f10d6030ead4c3c0d2f971377a95c38dd0b1e8f2ff0ef4ced83f6244fe06f3'),
    ('supabase/migrations/2026-12-17-madhouse-active-sports-exception-acknowledgement.sql','28f787941f5d1bc091092fe64d1e9cba90e905a12a7464183e2408b769019595'),
    ('supabase/migrations/2026-12-14-madhouse-pass-confirmation-venues.sql','90a43021edbbe8424cbb954ce9be7e3bc21cfd333ac03f87f0ce016ba33518c3'),
    ('supabase/migrations/2026-12-14-madhouse-health-screening-documents.sql','cca31bcc2bf4588811c22596980670c17ebc1be0c32cf02157b84d563a909473'),
    ('supabase/migrations/2026-12-15-madhouse-balance-card-split.sql','9b54b0aec0e070a6669ef2381a77b690eb4833c0bd76832e4003479f9ca3e6e3'),
    ('supabase/migrations/2026-12-16-madhouse-repeat-passes-and-card-balance.sql','9be6e538e35ba10f56f48586be358cd6901f06c707a1a0dfbff76ea9d8ed046f'),
    ('supabase/migrations/2026-12-14-production-madhouse-controlled-acceptance.sql','f835851432c950ef967e855e1c9c8c7a456dbc06d419c570a5ef24c18fc5e286'),
    ('supabase/migrations/2026-12-18-production-madhouse-day-pass-acceptance.sql','6410b1a0bb5ea0b5941e1f62847a816c9357c4a1c98068ee8f94413a37ee0611')
  ) as expected(migration_name,checksum)
  loop
    if not exists(select 1 from public.r12_schema_migrations where migration_name=v_name and checksum=v_sha)
      and not exists(select 1 from public.r12_schema_migrations where migration_name=regexp_replace(v_name,'^supabase/migrations/','') and checksum=v_sha) then
      raise exception 'Final migration ledger registration failed for %',v_name;
    end if;
    if exists(select 1 from public.r12_schema_migrations where migration_name in (v_name,regexp_replace(v_name,'^supabase/migrations/','')) and checksum is distinct from v_sha) then
      raise exception 'Final migration ledger checksum changed for %',v_name;
    end if;
  end loop;
end;
$postflight$;

select migration_name,checksum,source,applied_at,note
from public.r12_schema_migrations
where migration_name like 'supabase/migrations/2026-12-%madhouse%'
   or migration_name='supabase/migrations/2026-12-14-production-madhouse-controlled-acceptance.sql'
order by migration_name;
commit;
