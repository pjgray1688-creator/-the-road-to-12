-- Run in the Supabase SQL editor connected to Production.
-- Catalog metadata and aggregate planner statistics only; no member rows are read.
begin transaction read only;

select current_database() as database_name,
       current_user as sql_editor_role,
       to_regclass('public.r12_schema_migrations') as migration_ledger;

with target_functions(signature) as (values
  ('public.club_list_member_summaries(uuid)'),
  ('public.club_list_unlinked_membership_customers(uuid)'),
  ('public.club_list_member_directory_access_facts(uuid)'),
  ('public.club_get_member_activation_readiness(uuid)'),
  ('public.club_list_family_contracts_secure(uuid)'),
  ('public.club_search_membership_household_candidates(uuid,uuid,text,integer)')
)
select target_functions.signature,
       p.oid::regprocedure as installed_signature,
       pg_get_functiondef(p.oid) as installed_definition
from target_functions
left join pg_proc p on p.oid=to_regprocedure(target_functions.signature)
order by target_functions.signature;

select c.relname as table_name,
       greatest(c.reltuples,0)::bigint as estimated_rows,
       coalesce(s.seq_scan,0) as sequential_scans,
       coalesce(s.idx_scan,0) as index_scans,
       coalesce(s.n_live_tup,0) as estimated_live_rows
from pg_class c
join pg_namespace n on n.oid=c.relnamespace
left join pg_stat_user_tables s on s.relid=c.oid
where n.nspname='public'
  and c.relname in ('club_customers','club_members','club_memberships','club_membership_holders')
order by c.relname;

select tablename as table_name,
       indexname as index_name,
       indexdef as definition
from pg_indexes
where schemaname='public'
  and tablename in ('club_customers','club_members','club_memberships','club_membership_holders')
order by tablename,indexname;

select migration_name,checksum,source,note
from public.r12_schema_migrations
where migration_name in (
  'supabase/migrations/2026-12-17-madhouse-membership-only-directory.sql',
  'supabase/migrations/2026-12-21-madhouse-current-membership-selection.sql',
  'supabase/migrations/2026-12-21-club-membership-household-management-search-role.sql',
  'supabase/migrations/2026-12-30-member-account-readiness-and-cash-evidence.sql',
  'supabase/migrations/2027-01-31-club-historical-membership-review.sql'
)
order by migration_name;

rollback;
