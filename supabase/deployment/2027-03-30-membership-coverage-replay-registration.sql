-- Run only after applying
-- 2027-03-30-production-madhouse-settled-payment-coverage-replay.sql.
-- Registers this migration only after checking the installed safe path.
begin;
do $register$
declare
  v_migration_name constant text := 'supabase/migrations/2027-03-30-production-madhouse-settled-payment-coverage-replay.sql';
  v_migration_checksum constant text := 'e3b4341fd84c4e129d5920303a121825b0548d57c8fa3024b0a3b1e772d5f97a';
  existing_checksum text;
begin
  if to_regclass('public.r12_schema_migrations') is null
     or to_regclass('public.club_membership_coverage_reconciliation_events') is null
     or to_regprocedure('public.club_apply_paid_membership_obligation_coverage(uuid)') is null
     or not exists(select 1 from pg_trigger where tgrelid='public.club_membership_billing_obligations'::regclass
       and tgname='club_apply_paid_membership_obligation_coverage' and not tgisinternal and tgenabled<>'D')
     or not exists(select 1 from pg_trigger where tgrelid='public.club_membership_billing_payments'::regclass
       and tgname='club_apply_paid_membership_payment_coverage' and not tgisinternal and tgenabled<>'D')
     or has_function_privilege('authenticated','public.club_apply_paid_membership_obligation_coverage(uuid)','execute')
     or has_table_privilege('authenticated','public.club_membership_coverage_reconciliation_events','select') then
    raise exception 'Paid membership coverage replay postflight failed; migration not registered';
  end if;
  select r.checksum into existing_checksum from public.r12_schema_migrations r where r.migration_name=v_migration_name;
  if existing_checksum is not null and existing_checksum<>v_migration_checksum then
    raise exception 'Migration name is already registered with a different checksum';
  end if;
  insert into public.r12_schema_migrations(migration_name,checksum,source,note)
  values(v_migration_name,v_migration_checksum,'manual-forward-release',
    'Replayed fully settled exact Stripe/GoCardless membership obligations through the guarded validity and household entitlement projection; did not create or change collections')
  on conflict(migration_name) do nothing;
end;
$register$;
commit;

select migration_name,checksum,source,applied_at
from public.r12_schema_migrations
where migration_name='supabase/migrations/2027-03-30-production-madhouse-settled-payment-coverage-replay.sql';
