-- Run after applying the grant migration and its independent postflight.
begin;
do $preflight$
declare existing text;
begin
  if to_regclass('public.r12_schema_migrations') is null then raise exception 'R12 migration ledger is missing'; end if;
  if not has_table_privilege('service_role','public.club_member_import_rows','select')
    or not has_table_privilege('service_role','public.club_member_import_identities','select')
    or not has_table_privilege('service_role','public.club_locations','select') then
    raise exception 'GoCardless service-role grant postflight must pass before ledger registration';
  end if;
  select checksum into existing from public.r12_schema_migrations
    where migration_name='supabase/migrations/2026-12-02-gocardless-financial-import-read-grants.sql';
  if existing is not null and existing<>'9eb233559cad73772c93829c100a8525d3657236dbb5729e0b1f87ca33895141' then
    raise exception 'GoCardless grants migration checksum mismatch';
  end if;
end;
$preflight$;
insert into public.r12_schema_migrations(migration_name,checksum,source,note)
values ('supabase/migrations/2026-12-02-gocardless-financial-import-read-grants.sql','9eb233559cad73772c93829c100a8525d3657236dbb5729e0b1f87ca33895141',
  'manual-supabase-sql-editor','Exact service-role SELECT grants for verified GoCardless import reads')
on conflict (migration_name) do nothing;
do $verify$
begin
  if not exists(select 1 from public.r12_schema_migrations
    where migration_name='supabase/migrations/2026-12-02-gocardless-financial-import-read-grants.sql'
      and checksum='9eb233559cad73772c93829c100a8525d3657236dbb5729e0b1f87ca33895141') then
    raise exception 'GoCardless grants migration ledger registration failed';
  end if;
end;
$verify$;
select migration_name,checksum,source,applied_at,note from public.r12_schema_migrations
  where migration_name='supabase/migrations/2026-12-02-gocardless-financial-import-read-grants.sql';
commit;
