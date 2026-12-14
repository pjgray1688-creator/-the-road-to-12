-- Run only after the matching finance migration has been applied in the intended
-- environment and its independent postflight has succeeded. This transaction
-- registers that successful application; it does not execute the migration.
begin;

do $preflight$
declare existing_name text; existing_checksum text;
  expected_checksum constant text := '01e544440208115495302164783f24a6dd837b3412a7f60308f752a374b6e91a';
  full_name constant text := 'supabase/migrations/2026-12-14-madhouse-finance-classification-acceptance.sql';
  bare_name constant text := '2026-12-14-madhouse-finance-classification-acceptance.sql';
begin
  if to_regclass('public.r12_schema_migrations') is null then
    raise exception 'R12 migration ledger is missing';
  end if;
  if to_regprocedure('public.club_list_finance_commerce_category_report_secure(uuid,timestamptz,timestamptz,uuid)') is null
    or to_regprocedure('public.club_list_finance_reconciliation(uuid,timestamptz,timestamptz,uuid)') is null
    or to_regprocedure('public.club_list_finance_madhouse_balance_secure(uuid,timestamptz,timestamptz)') is null
    or to_regprocedure('public.club_list_gocardless_finance_transactions(uuid,timestamptz,timestamptz,integer)') is null
    or to_regprocedure('public.club_list_stripe_finance_transactions(uuid,timestamptz,timestamptz,integer)') is null
    or not exists(select 1 from pg_trigger where tgrelid='public.club_order_items'::regclass
      and tgname='club_order_item_reporting_category_snapshot' and not tgisinternal)
    or not exists(select 1 from information_schema.columns
      where table_schema='public' and table_name='club_commerce_products' and column_name='reporting_category'
        and column_default like '%other_products_services%')
    or not exists(select 1 from pg_proc p where p.oid=to_regprocedure('public.club_list_gocardless_finance_transactions(uuid,timestamptz,timestamptz,integer)')
      and pg_get_functiondef(p.oid) like '%provider_status_updated_at%charge_date%')
    or not exists(select 1 from pg_proc p where p.oid=to_regprocedure('public.club_list_stripe_finance_transactions(uuid,timestamptz,timestamptz,integer)')
      and pg_get_functiondef(p.oid) like '%source_duplicate%')
    or not exists(select 1 from pg_proc p where p.oid=to_regprocedure('public.club_list_finance_reconciliation(uuid,timestamptz,timestamptz,uuid)')
      and pg_get_functiondef(p.oid) like '%category_allocations%' and pg_get_functiondef(p.oid) like '%other_products_services%') then
    raise exception 'Finance migration postflight is incomplete; ledger registration stopped';
  end if;

  for existing_name,existing_checksum in
    select migration_name,checksum from public.r12_schema_migrations
    where migration_name in (full_name,bare_name)
  loop
    if existing_checksum<>expected_checksum then
      raise exception 'Conflicting migration ledger entry % has checksum %',existing_name,existing_checksum;
    end if;
  end loop;
end;
$preflight$;

insert into public.r12_schema_migrations(migration_name,checksum,source,note)
values ('supabase/migrations/2026-12-14-madhouse-finance-classification-acceptance.sql',
  '01e544440208115495302164783f24a6dd837b3412a7f60308f752a374b6e91a',
  'manual-supabase-sql-editor',
  'Madhouse Finance classification, provider-date, deduplication and Balance reporting acceptance')
on conflict (migration_name) do nothing;

do $verify$
begin
  if (select count(*) from public.r12_schema_migrations
      where migration_name='supabase/migrations/2026-12-14-madhouse-finance-classification-acceptance.sql'
        and checksum='01e544440208115495302164783f24a6dd837b3412a7f60308f752a374b6e91a')<>1 then
    raise exception 'Finance migration ledger registration verification failed';
  end if;
end;
$verify$;

select migration_name,checksum,source,applied_at,note
from public.r12_schema_migrations
where migration_name='supabase/migrations/2026-12-14-madhouse-finance-classification-acceptance.sql';
commit;
