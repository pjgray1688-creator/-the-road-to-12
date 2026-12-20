-- Register the forward auto-link and invitation-redemption correction only
-- after its migration body completed and postflight succeeded.
begin;
set local lock_timeout='5s';
set local statement_timeout='30s';

do $preflight$
declare v_name constant text := 'supabase/migrations/2026-12-20-madhouse-auto-link-verified-membership.sql';
  v_sha constant text := '4f5cbb025b7481e4efaa672f15b9345285867f5fed26c71047f14bd48726a84e';
begin
  if to_regclass('public.r12_schema_migrations') is null then
    raise exception 'R12 migration ledger is missing';
  end if;
  if exists(select 1 from public.r12_schema_migrations
    where migration_name in (v_name,regexp_replace(v_name,'^supabase/migrations/',''))
      and checksum is distinct from v_sha) then
    raise exception 'Invitation auto-link migration checksum conflict';
  end if;
  if to_regprocedure('public.club_auto_link_verified_imported_member()') is null
     or to_regprocedure('public.club_list_my_memberships()') is null
     or position('club_auto_link_verified_imported_member()' in pg_get_functiondef('public.club_list_my_memberships()'::regprocedure))=0
     or position('club_claim_existing_member(v_org.id,v_customer.id)' in pg_get_functiondef('public.club_auto_link_verified_imported_member()'::regprocedure))=0
     or position('email_confirmed_at is not null' in pg_get_functiondef('public.club_auto_link_verified_imported_member()'::regprocedure))=0
     or position('if not c.acceptance_test then' in pg_get_functiondef('public.club_claim_existing_member(uuid,uuid)'::regprocedure))=0
     or to_regprocedure('public.club_ensure_person_access_credentials(uuid,uuid)') is null
     or position('acceptance_test' in pg_get_functiondef('public.club_ensure_person_access_credentials(uuid,uuid)'::regprocedure))=0
     or has_function_privilege('anon','public.club_auto_link_verified_imported_member()','execute')
     or not has_function_privilege('authenticated','public.club_auto_link_verified_imported_member()','execute')
     or has_function_privilege('anon','public.club_list_my_memberships()','execute')
     or not has_function_privilege('authenticated','public.club_list_my_memberships()','execute') then
    raise exception 'Installed auto-link behavior or permissions do not match the forward migration';
  end if;
end;
$preflight$;

insert into public.r12_schema_migrations(migration_name,checksum,source,note)
values (
  'supabase/migrations/2026-12-20-madhouse-auto-link-verified-membership.sql',
  '4f5cbb025b7481e4efaa672f15b9345285867f5fed26c71047f14bd48726a84e',
  'manual-supabase-sql-editor',
  'Verified unique Madhouse email recognition through canonical membership claim and invitation redemption'
)
on conflict(migration_name) do nothing;

do $postflight$
begin
  if not exists(select 1 from public.r12_schema_migrations
    where migration_name='supabase/migrations/2026-12-20-madhouse-auto-link-verified-membership.sql'
      and checksum='4f5cbb025b7481e4efaa672f15b9345285867f5fed26c71047f14bd48726a84e') then
    raise exception 'Invitation auto-link migration ledger registration failed';
  end if;
end;
$postflight$;

select migration_name,checksum,source,applied_at,note
from public.r12_schema_migrations
where migration_name='supabase/migrations/2026-12-20-madhouse-auto-link-verified-membership.sql';
commit;
