-- Run only after applying the migration and reviewing its postflight.
-- A mismatch or failed privilege check stops registration.
begin;
do $register$
declare
  v_name constant text:='supabase/migrations/2026-12-03-madhouse-finance-provider-read-grants.sql';
  v_checksum constant text:='0abde262908b3b066416dbfcf6cbff6a55c08c8bf7b2797336214a6dfe4459b6';
  v_existing text;
begin
  if to_regclass('public.r12_schema_migrations') is null
    or not has_table_privilege('service_role','public.club_legacy_membership_review','select')
    or not has_table_privilege('service_role','public.club_provider_customer_identity_links','select')
    or not has_table_privilege('service_role','public.club_provider_financial_transactions','select')
    or has_table_privilege('authenticated','public.club_provider_customer_identity_links','select')
    or has_table_privilege('anon','public.club_provider_customer_identity_links','select')
    or has_table_privilege('authenticated','public.club_legacy_membership_review','select')
    or has_table_privilege('anon','public.club_legacy_membership_review','select')
    or has_table_privilege('authenticated','public.club_provider_financial_transactions','select')
    or has_table_privilege('anon','public.club_provider_financial_transactions','select') then
    raise exception 'Finance provider read-grant postflight failed; no marker was registered';
  end if;
  select checksum into v_existing from public.r12_schema_migrations where migration_name=v_name;
  if v_existing is not null and v_existing<>v_checksum then raise exception 'Finance provider read-grant checksum mismatch'; end if;
  insert into public.r12_schema_migrations(migration_name,checksum,source,note)
  values(v_name,v_checksum,'manual-forward-release','Register three narrowly scoped Finance service-role SELECT grants')
  on conflict(migration_name) do nothing;
end;
$register$;
commit;
