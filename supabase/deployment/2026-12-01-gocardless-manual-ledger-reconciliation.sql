-- Metadata-only ledger reconciliation for migrations manually applied in Production.
-- It does not execute either migration. SHA-256 values were computed from the exact repository files.
begin;
do $preflight$
declare existing_checksum text;
begin
  if to_regclass('public.r12_schema_migrations') is null then raise exception 'R12 migration ledger is missing'; end if;
  if to_regprocedure('public.club_get_my_join_gocardless_account(uuid)') is null
    or to_regprocedure('public.club_record_gocardless_account_event(uuid,text,text,text,text,text,text,text,text,text,integer,text,date,timestamptz)') is null then
    raise exception 'GoCardless routing or event RPC is missing';
  end if;
  if not has_function_privilege('authenticated','public.club_get_my_join_gocardless_account(uuid)','EXECUTE')
    or has_function_privilege('anon','public.club_get_my_join_gocardless_account(uuid)','EXECUTE')
    or not has_function_privilege('service_role','public.club_record_gocardless_account_event(uuid,text,text,text,text,text,text,text,text,text,integer,text,date,timestamptz)','EXECUTE')
    or has_function_privilege('authenticated','public.club_record_gocardless_account_event(uuid,text,text,text,text,text,text,text,text,text,integer,text,date,timestamptz)','EXECUTE') then
    raise exception 'GoCardless RPC grants do not match the expected contract';
  end if;
  if not exists(select 1 from information_schema.columns where table_schema='public' and table_name='club_membership_join_requests' and column_name='gocardless_account_key')
    or not exists(select 1 from information_schema.columns where table_schema='public' and table_name='club_membership_billing_arrangements' and column_name='provider_account_key')
    or not exists(select 1 from information_schema.columns where table_schema='public' and table_name='club_membership_billing_obligations' and column_name='provider_account_key')
    or to_regclass('public.club_gocardless_account_events') is null then raise exception 'GoCardless migration objects are incomplete'; end if;
  if not exists(select 1 from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relname='club_gocardless_account_events' and c.relrowsecurity)
    or has_table_privilege('anon','public.club_gocardless_account_events','SELECT')
    or has_table_privilege('authenticated','public.club_gocardless_account_events','SELECT') then raise exception 'GoCardless event table is not safely restricted'; end if;
  select checksum into existing_checksum from public.r12_schema_migrations where migration_name='supabase/migrations/2026-12-01-gocardless-account-routing.sql';
  if existing_checksum is not null and existing_checksum<>'fc34082ea0bb09ac6723a10d76124503629ab89dd161ab2735b763fc28d54df7' then raise exception 'Account-routing checksum mismatch'; end if;
  select checksum into existing_checksum from public.r12_schema_migrations where migration_name='supabase/migrations/2026-12-01-gocardless-dual-account-webhook-observations.sql';
  if existing_checksum is not null and existing_checksum<>'28b30bba7a1b0fa7b144ec879bb51bd05bcead1a8a57e07e37573f3034195c76' then raise exception 'Webhook-observation checksum mismatch'; end if;
end;
$preflight$;
insert into public.r12_schema_migrations(migration_name,checksum,source,note)
values
 ('supabase/migrations/2026-12-01-gocardless-account-routing.sql','fc34082ea0bb09ac6723a10d76124503629ab89dd161ab2735b763fc28d54df7','manual-supabase-sql-editor','Applied manually in Production on 2026-12-01; ledger reconciliation only; migration not replayed.'),
 ('supabase/migrations/2026-12-01-gocardless-dual-account-webhook-observations.sql','28b30bba7a1b0fa7b144ec879bb51bd05bcead1a8a57e07e37573f3034195c76','manual-supabase-sql-editor','Applied manually in Production on 2026-12-01; ledger reconciliation only; migration not replayed.')
on conflict (migration_name) do nothing;
do $verify$
begin
  if (select count(*) from public.r12_schema_migrations where
    (migration_name='supabase/migrations/2026-12-01-gocardless-account-routing.sql' and checksum='fc34082ea0bb09ac6723a10d76124503629ab89dd161ab2735b763fc28d54df7')
    or (migration_name='supabase/migrations/2026-12-01-gocardless-dual-account-webhook-observations.sql' and checksum='28b30bba7a1b0fa7b144ec879bb51bd05bcead1a8a57e07e37573f3034195c76'))<>2 then raise exception 'Ledger verification failed'; end if;
end;
$verify$;
select migration_name,checksum,source,applied_at,note from public.r12_schema_migrations
where migration_name in ('supabase/migrations/2026-12-01-gocardless-account-routing.sql','supabase/migrations/2026-12-01-gocardless-dual-account-webhook-observations.sql')
order by migration_name;
commit;
