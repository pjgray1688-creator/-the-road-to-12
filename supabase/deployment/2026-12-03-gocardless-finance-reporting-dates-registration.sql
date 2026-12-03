-- Register only after applying the migration and reviewing its postflight.
begin;
do $register$
declare
  v_name constant text:='supabase/migrations/2026-12-03-gocardless-finance-reporting-dates.sql';
  v_checksum constant text:='232cb7aab0acb7ea4de7a71600c1365559536f518553a47d91b003e5d05fc3c3';
  v_existing text;
  v_definition text;
begin
  if to_regclass('public.r12_schema_migrations') is null then raise exception 'R12 deployment ledger is unavailable'; end if;
  select pg_get_functiondef(to_regprocedure('public.club_list_gocardless_finance_transactions(uuid,timestamptz,timestamptz,integer)')) into v_definition;
  if v_definition is null or position('Europe/London' in v_definition)=0
    or position('provider_status_updated_at' in v_definition)=0
    or position('provider_paid_out_undated_count' in v_definition)=0
    or not has_function_privilege('authenticated','public.club_list_gocardless_finance_transactions(uuid,timestamptz,timestamptz,integer)','EXECUTE')
    or has_function_privilege('anon','public.club_list_gocardless_finance_transactions(uuid,timestamptz,timestamptz,integer)','EXECUTE') then
    raise exception 'GoCardless reporting date postflight failed; no marker was registered';
  end if;
  select checksum into v_existing from public.r12_schema_migrations where migration_name=v_name;
  if v_existing is not null and v_existing<>v_checksum then raise exception 'GoCardless reporting date checksum mismatch'; end if;
  insert into public.r12_schema_migrations(migration_name,checksum,source,note)
  values(v_name,v_checksum,'manual-forward-release','Separate scheduled collection dates and provider-paid status dates in Finance')
  on conflict(migration_name) do nothing;
end;
$register$;
commit;
