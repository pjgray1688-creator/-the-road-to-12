-- Run only after 2026-12-21-madhouse-member-link-recovery.sql completed.
begin;
set local lock_timeout='5s';
set local statement_timeout='30s';
do $preflight$
declare n constant text:='supabase/migrations/2026-12-21-madhouse-member-link-recovery.sql';
  h constant text:='001d7924eec11992b4f5fdbc988eecce9d9e1ff3794b0b67e18944e3080b17b0';
begin
  if to_regclass('public.r12_schema_migrations') is null then raise exception 'R12 migration ledger is missing'; end if;
  if exists(select 1 from public.r12_schema_migrations where migration_name in (n,regexp_replace(n,'^supabase/migrations/','')) and checksum is distinct from h) then raise exception 'Link recovery migration checksum conflict'; end if;
  if position('club_auto_link_verified_imported_member()' in pg_get_functiondef('public.club_list_my_memberships()'::regprocedure))=0
    or has_function_privilege('anon','public.club_list_my_memberships()','execute')
    or not has_function_privilege('authenticated','public.club_list_my_memberships()','execute') then raise exception 'Link recovery postflight is not installed'; end if;
end; $preflight$;
insert into public.r12_schema_migrations(migration_name,checksum,source,note)
values('supabase/migrations/2026-12-21-madhouse-member-link-recovery.sql','001d7924eec11992b4f5fdbc988eecce9d9e1ff3794b0b67e18944e3080b17b0','manual-supabase-sql-editor','Reinstate guarded verified Madhouse linking on native and browser membership reads')
on conflict(migration_name) do nothing;
do $postflight$ begin
  if not exists(select 1 from public.r12_schema_migrations where migration_name='supabase/migrations/2026-12-21-madhouse-member-link-recovery.sql' and checksum='001d7924eec11992b4f5fdbc988eecce9d9e1ff3794b0b67e18944e3080b17b0') then raise exception 'Link recovery ledger registration failed'; end if;
end; $postflight$;
commit;
