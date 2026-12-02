-- READ ONLY postflight. Compare the migration checksum with the reviewed
-- artifact before relying on any Finance figure.
select migration_name,checksum,applied_at
from public.r12_schema_migrations
where migration_name in (
  'supabase/migrations/2026-11-13-club-finance-revenue-breakdowns.sql',
  'supabase/migrations/2026-12-11-club-pos-line-refunds.sql',
  'supabase/migrations/2026-11-13-club-glow-finance-report-rpc.sql',
  'supabase/migrations/2026-11-13-club-finance-member-counts-rpc.sql',
  'supabase/migrations/2027-03-03-madhouse-finance-reporting-rpcs.sql'
)
order by migration_name;

select migration_name,checksum=(case migration_name
    when 'supabase/migrations/2026-11-13-club-finance-revenue-breakdowns.sql' then 'c33e0a275e5d539a9fc27f9d75c34c42cefa83b26ea9eba92a50137dbb39722a'
    when 'supabase/migrations/2027-03-03-madhouse-finance-reporting-rpcs.sql' then '4ec6023d2122bfee5bae8523399d166a5d74e8f845222759db038a3963f7acb3'
  end) as checksum_matches_reviewed_artifact
from public.r12_schema_migrations
where migration_name in (
  'supabase/migrations/2026-11-13-club-finance-revenue-breakdowns.sql',
  'supabase/migrations/2027-03-03-madhouse-finance-reporting-rpcs.sql'
);

select p.oid::regprocedure as signature,p.prosecdef as security_definer,
  has_function_privilege('authenticated',p.oid,'EXECUTE') as authenticated_execute,
  has_function_privilege('anon',p.oid,'EXECUTE') as anon_execute,
  p.proconfig as function_settings
from pg_proc p join pg_namespace n on n.oid=p.pronamespace
where n.nspname='public' and p.proname in (
  'club_list_finance_reconciliation','club_list_glow_finance_report',
  'club_list_finance_commerce_category_report_secure','club_list_finance_madhouse_balance_secure',
  'club_finance_member_counts_secure'
)
order by p.proname;

select to_regprocedure('public.club_list_finance_reconciliation(uuid,timestamptz,timestamptz,uuid)') is not null as commerce_report_present,
  to_regprocedure('public.club_list_glow_finance_report(uuid,timestamptz,timestamptz,uuid)') is not null as glow_report_present,
  to_regprocedure('public.club_list_finance_commerce_category_report_secure(uuid,timestamptz,timestamptz,uuid)') is not null as category_report_present,
  to_regprocedure('public.club_list_finance_madhouse_balance_secure(uuid,timestamptz,timestamptz)') is not null as balance_report_present,
  to_regprocedure('public.club_finance_member_counts_secure(uuid)') is not null as member_count_report_present;

-- The authenticated owner should also load Finance once with All locations and
-- once per venue. Record the returned PostgREST/PostgreSQL error code and
-- message from application logs for any RPC that fails; the catalog checks
-- above cannot prove an RPC payload against a real tenant's rows.
