-- Registration only: run after the reviewed finance breakdown and forward RPC
-- migrations have completed successfully. This does not install functions.
-- Refuses any existing name with a different checksum.
do $register$
declare v_name text; v_checksum text; v_existing text;
begin
  if to_regclass('public.r12_schema_migrations') is null
     or to_regprocedure('public.club_list_finance_reconciliation(uuid,timestamptz,timestamptz,uuid)') is null
     or to_regprocedure('public.club_list_glow_finance_report(uuid,timestamptz,timestamptz,uuid)') is null
     or to_regprocedure('public.club_list_finance_commerce_category_report_secure(uuid,timestamptz,timestamptz,uuid)') is null
     or to_regprocedure('public.club_list_finance_madhouse_balance_secure(uuid,timestamptz,timestamptz)') is null
     or to_regprocedure('public.club_finance_member_counts_secure(uuid)') is null
     or to_regprocedure('public.club_list_gocardless_finance_transactions(uuid,timestamptz,timestamptz,integer)') is null
     or not exists(select 1 from information_schema.columns where table_schema='public' and table_name='club_order_items' and column_name='reporting_category') then
    raise exception 'Finance RPC/schema postflight failed; no migration markers were registered';
  end if;
  for v_name,v_checksum in select * from (values
    ('supabase/migrations/2026-11-13-club-finance-revenue-breakdowns.sql','c33e0a275e5d539a9fc27f9d75c34c42cefa83b26ea9eba92a50137dbb39722a'),
    ('supabase/migrations/2027-03-03-madhouse-finance-reporting-rpcs.sql','4ec6023d2122bfee5bae8523399d166a5d74e8f845222759db038a3963f7acb3')
  ) required(migration_name,checksum) loop
    select checksum into v_existing from public.r12_schema_migrations where migration_name=v_name;
    if v_existing is not null and v_existing<>v_checksum then
      raise exception 'Finance migration checksum mismatch for %',v_name;
    end if;
  end loop;
  insert into public.r12_schema_migrations(migration_name,checksum,source,note) values
    ('supabase/migrations/2026-11-13-club-finance-revenue-breakdowns.sql','c33e0a275e5d539a9fc27f9d75c34c42cefa83b26ea9eba92a50137dbb39722a','manual-forward-release','Madhouse finance reporting'),
    ('supabase/migrations/2027-03-03-madhouse-finance-reporting-rpcs.sql','4ec6023d2122bfee5bae8523399d166a5d74e8f845222759db038a3963f7acb3','manual-forward-release','Madhouse finance reporting')
  on conflict (migration_name) do nothing;
end;
$register$;
