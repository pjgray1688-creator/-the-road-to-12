-- Register only after applying 2027-03-31-madhouse-legacy-payment-coverage-allocation.sql.
-- This transaction does not run the migration body or mutate member/payment data.
begin;
do $register$
declare
  v_name constant text := 'supabase/migrations/2027-03-31-madhouse-legacy-payment-coverage-allocation.sql';
  v_checksum constant text := '3cbfa365daab76593cc0b9f8006eab848a9dcae55474b0ed7f51bf64ccab7a42';
  installed text;
begin
  if to_regclass('public.r12_schema_migrations') is null
     or to_regclass('public.club_membership_legacy_payment_allocations') is null
     or to_regclass('public.club_membership_legacy_payment_coverage_review') is null
     or to_regclass('public.club_membership_legacy_payment_coverage_audit') is null
     or to_regprocedure('public.club_allocate_verified_legacy_membership_payment(uuid,uuid,uuid,uuid,timestamptz,timestamptz,jsonb,text)') is null
     or to_regprocedure('public.club_reconcile_gocardless_legacy_membership_webhook(text)') is null
     or to_regprocedure('public.club_reconcile_stripe_legacy_membership_webhook(text,text,text,text,text,integer,text,text,timestamptz,timestamptz)') is null
     or has_function_privilege('service_role','public.club_reconcile_gocardless_legacy_membership_webhook(text)','execute') is false
     or has_function_privilege('service_role','public.club_reconcile_stripe_legacy_membership_webhook(text,text,text,text,text,integer,text,text,timestamptz,timestamptz)','execute') is false
     or has_function_privilege('authenticated','public.club_allocate_verified_legacy_membership_payment(uuid,uuid,uuid,uuid,timestamptz,timestamptz,jsonb,text)','execute')
     or has_table_privilege('authenticated','public.club_membership_legacy_payment_allocations','select')
     or not exists(select 1 from pg_trigger where tgrelid='public.club_provider_financial_transactions'::regclass
       and tgname='club_reconcile_legacy_membership_payment_reversal' and not tgisinternal and tgenabled<>'D')
     or not exists(select 1 from pg_trigger where tgrelid='public.club_membership_legacy_payment_coverage_audit'::regclass
       and tgname='club_legacy_coverage_audit_append_only' and not tgisinternal and tgenabled<>'D') then
    raise exception 'Legacy coverage allocation postflight failed; migration not registered';
  end if;
  select checksum into installed from public.r12_schema_migrations where migration_name=v_name;
  if installed is not null and installed<>v_checksum then
    raise exception 'Migration name is registered with a different checksum';
  end if;
  insert into public.r12_schema_migrations(migration_name,checksum,source,note)
  values(v_name,v_checksum,'manual-forward-release',
    'Allocates only exact provider-verified recurring legacy membership payments against manager-reviewed identity, amount and cadence; preserves external collections and logs ambiguity and reversals')
  on conflict(migration_name) do nothing;
end;
$register$;
commit;

select migration_name,checksum,source,applied_at
from public.r12_schema_migrations
where migration_name='supabase/migrations/2027-03-31-madhouse-legacy-payment-coverage-allocation.sql';

