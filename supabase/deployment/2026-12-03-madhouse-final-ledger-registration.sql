-- Register only the listed forward migrations, and only after each file has
-- actually been applied and the independent postflight has been reviewed.
-- If Production preflight already shows a matching ledger row, do not replay
-- or re-register it. If a file was not applied, remove its registration block
-- before running this script. A checksum mismatch is a stop condition.
begin;

do $register_gocardless_identity$
declare
  v_name constant text:='supabase/migrations/2027-03-05-provider-customer-identity-duplicates.sql';
  v_checksum constant text:='f31e286c99d9ae4d419545514345088e480559bd681766c3fee3e391de5186e7';
  v_existing text;
begin
  if to_regclass('public.r12_schema_migrations') is null
     or to_regprocedure('public.club_link_verified_gocardless_customer(uuid,uuid,text,text,uuid,text,text)') is null
     or to_regprocedure('public.club_link_verified_stripe_customer(uuid,uuid,text,text,uuid,text,text)') is null
     or not exists(select 1 from pg_constraint where conrelid='public.club_provider_customer_identity_links'::regclass
       and contype='u' and lower(pg_get_constraintdef(oid))='unique (organisation_id, provider_type, provider_account_key, provider_customer_reference)')
     or has_function_privilege('authenticated','public.club_link_verified_gocardless_customer(uuid,uuid,text,text,uuid,text,text)','EXECUTE')
     or has_function_privilege('anon','public.club_link_verified_gocardless_customer(uuid,uuid,text,text,uuid,text,text)','EXECUTE')
     or not has_function_privilege('service_role','public.club_link_verified_gocardless_customer(uuid,uuid,text,text,uuid,text,text)','EXECUTE')
     or has_function_privilege('authenticated','public.club_link_verified_stripe_customer(uuid,uuid,text,text,uuid,text,text)','EXECUTE')
     or has_function_privilege('anon','public.club_link_verified_stripe_customer(uuid,uuid,text,text,uuid,text,text)','EXECUTE')
     or not has_function_privilege('service_role','public.club_link_verified_stripe_customer(uuid,uuid,text,text,uuid,text,text)','EXECUTE')
     or exists(select 1 from pg_constraint where conrelid='public.club_provider_customer_identity_links'::regclass
       and contype='u' and pg_get_constraintdef(oid)='UNIQUE (organisation_id, provider_type, provider_account_key, customer_id)') then
    raise exception 'GoCardless identity migration postflight failed; no marker was registered';
  end if;
  select checksum into v_existing from public.r12_schema_migrations where migration_name=v_name;
  if v_existing is not null and v_existing<>v_checksum then raise exception 'GoCardless identity migration checksum mismatch'; end if;
  insert into public.r12_schema_migrations(migration_name,checksum,source,note)
  values(v_name,v_checksum,'manual-forward-release','Allow reviewed provider identities to map to one R12 customer')
  on conflict(migration_name) do nothing;
end;
$register_gocardless_identity$;

do $register_finance$
declare
  v_name constant text:='supabase/migrations/2027-03-03-madhouse-finance-reporting-rpcs.sql';
  v_checksum constant text:='dbfd5fe9103f5acd629379aa3e16fe8b70ad7890b6643bcd027a65e0d140fd23';
  v_existing text;
begin
  if to_regclass('public.r12_schema_migrations') is null
     or to_regprocedure('public.club_list_finance_reconciliation(uuid,timestamptz,timestamptz,uuid)') is null
     or to_regprocedure('public.club_list_glow_finance_report(uuid,timestamptz,timestamptz,uuid)') is null
     or to_regprocedure('public.club_list_stripe_finance_transactions(uuid,timestamptz,timestamptz,integer)') is null
     or not exists(select 1 from information_schema.columns where table_schema='public' and table_name='club_order_items' and column_name='reporting_category') then
    raise exception 'Finance RPC migration postflight failed; no marker was registered';
  end if;
  select checksum into v_existing from public.r12_schema_migrations where migration_name=v_name;
  if v_existing is not null and v_existing<>v_checksum then raise exception 'Finance RPC migration checksum mismatch'; end if;
  insert into public.r12_schema_migrations(migration_name,checksum,source,note)
  values(v_name,v_checksum,'manual-forward-release','Madhouse final Finance reporting RPCs including Stripe ledger read')
  on conflict(migration_name) do nothing;
end;
$register_finance$;

do $register_handover$
declare
  v_name constant text:='supabase/migrations/2026-12-04-madhouse-recurring-schedule-handover.sql';
  v_checksum constant text:='7aee08ae572e02ca0cd7b4af6aa3028692d171f75d6d2728e2a075afed8b354b';
  v_existing text;
begin
  if to_regclass('public.r12_schema_migrations') is null
     or to_regclass('public.club_membership_schedule_imports') is null
     or to_regclass('public.club_membership_collection_handovers') is null
     or not exists(select 1 from pg_constraint where conrelid='public.club_membership_schedule_imports'::regclass
       and contype='u' and pg_get_constraintdef(oid)='UNIQUE (organisation_id, source_fingerprint)')
     or to_regprocedure('public.club_record_membership_collection_handover(uuid,text,timestamptz,uuid,boolean,text,boolean)') is null
     or to_regprocedure('public.club_suspend_membership_collections(uuid,text)') is null
     or to_regprocedure('public.club_approve_membership_schedule_import(uuid,uuid,text)') is null then
    raise exception 'Collection handover migration postflight failed; no marker was registered';
  end if;
  select checksum into v_existing from public.r12_schema_migrations where migration_name=v_name;
  if v_existing is not null and v_existing<>v_checksum then raise exception 'Collection handover migration checksum mismatch'; end if;
  insert into public.r12_schema_migrations(migration_name,checksum,source,note)
  values(v_name,v_checksum,'manual-forward-release','Audited schedule staging and collection handover evidence')
  on conflict(migration_name) do nothing;
end;
$register_handover$;

do $register_collection_safety$
declare
  v_name constant text:='supabase/migrations/2026-12-05-madhouse-collection-submission-safety.sql';
  v_checksum constant text:='2cbd0913708935eae39c04252451c223784f2119201760cb5f406cd47c706fb7';
  v_existing text;
begin
  if to_regclass('public.r12_schema_migrations') is null
     or to_regprocedure('public.club_authorize_gocardless_collection_submission(uuid,text)') is null
     or position('collection_control' in pg_get_functiondef(to_regprocedure('public.club_claim_due_gocardless_collections(integer,text,integer)')))=0
     or position('emergency_suspended_at' in pg_get_functiondef(to_regprocedure('public.club_claim_due_gocardless_collections(integer,text,integer)')))=0
     or position('emergency_suspended_at' in pg_get_functiondef(to_regprocedure('public.club_authorize_gocardless_collection_submission(uuid,text)')))=0
     or exists(select 1 from pg_constraint where conrelid='public.club_membership_schedule_import_rows'::regclass
       and conname='club_membership_schedule_import_rows_organisation_id_source_schedule_reference_key')
     or has_function_privilege('authenticated','public.club_authorize_gocardless_collection_submission(uuid,text)','EXECUTE')
     or has_function_privilege('anon','public.club_authorize_gocardless_collection_submission(uuid,text)','EXECUTE')
     or not has_function_privilege('service_role','public.club_authorize_gocardless_collection_submission(uuid,text)','EXECUTE') then
    raise exception 'Collection submission safety postflight failed; no marker was registered';
  end if;
  select checksum into v_existing from public.r12_schema_migrations where migration_name=v_name;
  if v_existing is not null and v_existing<>v_checksum then raise exception 'Collection safety migration checksum mismatch'; end if;
  insert into public.r12_schema_migrations(migration_name,checksum,source,note)
  values(v_name,v_checksum,'manual-forward-release','Fail-closed collection submission and schedule revision safety')
  on conflict(migration_name) do nothing;
end;
$register_collection_safety$;

commit;

select migration_name,checksum,source,applied_at
from public.r12_schema_migrations
where migration_name in (
  'supabase/migrations/2027-03-05-provider-customer-identity-duplicates.sql',
  'supabase/migrations/2027-03-03-madhouse-finance-reporting-rpcs.sql',
  'supabase/migrations/2026-12-04-madhouse-recurring-schedule-handover.sql',
  'supabase/migrations/2026-12-05-madhouse-collection-submission-safety.sql')
order by migration_name;
