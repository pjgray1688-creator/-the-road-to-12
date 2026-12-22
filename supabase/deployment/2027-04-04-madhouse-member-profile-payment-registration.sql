-- Run only after the 4 April migration and postflight both succeed.
begin;
do $register$
declare
  n constant text := 'supabase/migrations/2027-04-04-madhouse-profile-payments-and-ledger-ux.sql';
  h constant text := '60ecaeaafccd050190c04df7d68a9e454139a17aea3aabc49f0fdcb86e7cb4c5';
  existing text;
  detail_source text;
begin
  select p.prosrc into detail_source from pg_proc p
    where p.oid=to_regprocedure('public.club_get_membership_management_detail(uuid,uuid)');
  if detail_source is null or position('to_jsonb(pay)' in detail_source)=0 or position('to_jsonb(cp)' in detail_source)=0
    or position('coverage_end_at at time zone ''Europe/London''' in detail_source)=0 then
    raise exception 'Installed membership detail RPC does not match the compatible inclusive-date implementation';
  end if;
  if to_regprocedure('public.club_record_manual_membership_payment_allocation(uuid,uuid,uuid,uuid,text,integer,integer,date,date,date,text,text,text,uuid)') is null
    or to_regprocedure('public.club_list_available_manual_membership_payment_receipts(uuid)') is null
    or to_regprocedure('public.club_get_member_profile_audit_activity(uuid,uuid)') is null
    or to_regprocedure('public.club_get_member_staff_notes(uuid,uuid)') is null
    or to_regprocedure('public.club_save_member_staff_note(uuid,uuid,uuid,text,text,boolean)') is null then
    raise exception 'Payment receipt or staff note/activity RPCs are missing';
  end if;
  if not exists(select 1 from pg_class c join pg_namespace s on s.oid=c.relnamespace
      where s.nspname='public' and c.relname='club_member_staff_notes' and c.relrowsecurity)
    or not exists(select 1 from pg_class c join pg_namespace s on s.oid=c.relnamespace
      where s.nspname='public' and c.relname='club_member_staff_note_revisions' and c.relrowsecurity) then
    raise exception 'Staff note tables are missing row-level security';
  end if;
  if exists(select 1 from information_schema.columns where table_schema='public'
      and table_name='club_memberships' and column_name='updated_at') then
    raise exception 'Unexpected club_memberships.updated_at column found; inspect schema before registering';
  end if;
  select checksum into existing from public.r12_schema_migrations where migration_name=n;
  if existing is not null and existing<>h then raise exception 'Member profile/payment migration checksum conflict'; end if;
  insert into public.r12_schema_migrations(migration_name,checksum,source,note)
  values(n,h,'manual-forward-release','Production-compatible membership detail RPC, inclusive Europe/London coverage fallback, explicit receipt allocation, audited staff-only member notes and activity timeline')
  on conflict(migration_name) do nothing;
end;
$register$;
commit;

select migration_name,checksum,source,applied_at,note
from public.r12_schema_migrations
where migration_name='supabase/migrations/2027-04-04-madhouse-profile-payments-and-ledger-ux.sql';
