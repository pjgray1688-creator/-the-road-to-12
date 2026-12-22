-- Read only. Run before the 4 April forward profile/payment release.
select to_regprocedure('public.club_get_membership_management_detail(uuid,uuid)') as current_detail_rpc,
       to_regprocedure('public.club_record_manual_membership_payment_allocation(uuid,uuid,uuid,uuid,text,integer,integer,date,date,date,text,text,text)') as current_allocation_rpc,
       to_regclass('public.club_manual_membership_payment_receipts') as manual_receipts,
       to_regclass('public.club_manual_membership_payment_allocations') as manual_allocations;

select exists(select 1 from information_schema.columns where table_schema='public'
  and table_name='club_memberships' and column_name='updated_at') as unexpected_membership_updated_at_column;

select migration_name,checksum,source,applied_at,note
from public.r12_schema_migrations
where migration_name in (
  'supabase/migrations/2027-04-03-madhouse-membership-management-installed-schema-hotfix.sql',
  'supabase/migrations/2027-04-04-madhouse-profile-payments-and-ledger-ux.sql'
)
order by migration_name;
