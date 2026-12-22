-- Read-only Production preflight for staff-recorded manual membership receipts.
with expected(migration_name,checksum,sequence) as (
  values ('supabase/migrations/2027-04-01-madhouse-manual-membership-payment-allocations.sql',
    'df63322840bb8df42bd00734d899c6943931938da1e0591e922e7a5eda77c103',5)
)
select e.sequence,e.migration_name,e.checksum expected_checksum,m.checksum registered_checksum,m.source,m.applied_at,
  case when m.migration_name is null then 'NOT_REGISTERED'
       when m.checksum<>e.checksum then 'CHECKSUM_MISMATCH_STOP' else 'LEDGER_VERIFIED' end ledger_result
from expected e left join public.r12_schema_migrations m using(migration_name);

select to_regclass('public.club_manual_membership_payment_receipts') receipts_table,
  to_regclass('public.club_manual_membership_payment_allocations') allocations_table,
  to_regprocedure('public.club_record_manual_membership_payment_allocation(uuid,uuid,uuid,uuid,text,integer,integer,date,date,date,text,text,text)') allocation_rpc,
  to_regprocedure('public.club_list_member_membership_management_details(uuid,uuid)') membership_details_list_rpc,
  to_regprocedure('public.club_list_finance_membership_cash_receipts_secure(uuid,timestamptz,timestamptz,uuid,integer)') finance_receipts_rpc,
  to_regprocedure('public.club_get_membership_management_detail(uuid,uuid)') membership_detail_rpc,
  (select relrowsecurity from pg_class where oid=to_regclass('public.club_manual_membership_payment_receipts')) receipts_rls,
  (select relrowsecurity from pg_class where oid=to_regclass('public.club_manual_membership_payment_allocations')) allocations_rls;

select exists(select 1 from information_schema.columns where table_schema='public'
  and table_name='club_memberships' and column_name='updated_at') as membership_updated_at_exists;

select p.oid::regprocedure function_name,
  has_function_privilege('authenticated',p.oid,'execute') authenticated_can_execute,
  has_function_privilege('anon',p.oid,'execute') anon_can_execute,
  has_function_privilege('public',p.oid,'execute') public_can_execute,
  pg_get_functiondef(p.oid) installed_definition
from pg_proc p where p.oid=to_regprocedure(
  'public.club_record_manual_membership_payment_allocation(uuid,uuid,uuid,uuid,text,integer,integer,date,date,date,text,text,text)');
