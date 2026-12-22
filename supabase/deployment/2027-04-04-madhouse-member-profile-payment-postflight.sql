-- Read only. Confirm schema compatibility, staff-only RPCs, inclusive London
-- coverage dates and the database-backed notes/activity implementation.
select p.oid::regprocedure as detail_rpc,
       position('to_jsonb(pay)' in p.prosrc)>0 as optional_payment_fields_are_json_accessed,
       position('to_jsonb(cp)' in p.prosrc)>0 as optional_counter_fields_are_json_accessed,
       position('coverage_end_at at time zone ''Europe/London''' in p.prosrc)>0 as inclusive_london_end_fallback,
       position('club_membership_billing_payments' in p.prosrc)>0 as payment_rows_required_for_coverage
from pg_proc p
where p.oid=to_regprocedure('public.club_get_membership_management_detail(uuid,uuid)');

select to_regprocedure('public.club_record_manual_membership_payment_allocation(uuid,uuid,uuid,uuid,text,integer,integer,date,date,date,text,text,text,uuid)') as existing_receipt_allocator,
       to_regprocedure('public.club_list_available_manual_membership_payment_receipts(uuid)') as available_receipts_rpc,
       to_regprocedure('public.club_get_member_profile_audit_activity(uuid,uuid)') as member_activity_rpc,
       to_regprocedure('public.club_get_member_staff_notes(uuid,uuid)') as staff_notes_read_rpc,
       to_regprocedure('public.club_save_member_staff_note(uuid,uuid,uuid,text,text,boolean)') as staff_notes_write_rpc;

select c.relname as table_name,c.relrowsecurity as rls_enabled
from pg_class c join pg_namespace n on n.oid=c.relnamespace
where n.nspname='public' and c.relname in ('club_member_staff_notes','club_member_staff_note_revisions')
order by c.relname;

select exists(select 1 from information_schema.columns where table_schema='public'
  and table_name='club_memberships' and column_name='updated_at') as unexpected_membership_updated_at_column;

select migration_name,checksum,source,applied_at,note
from public.r12_schema_migrations
where migration_name='supabase/migrations/2027-04-04-madhouse-profile-payments-and-ledger-ux.sql';
