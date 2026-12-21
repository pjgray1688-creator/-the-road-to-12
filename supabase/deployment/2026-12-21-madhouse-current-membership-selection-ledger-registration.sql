-- Execute only after applying the corresponding forward migration and
-- confirming its in-transaction postflight.
begin;
do $register$
declare
  v_name constant text:='supabase/migrations/2026-12-21-madhouse-current-membership-selection.sql';
  v_checksum constant text:='b262aa62de30d6fa96b071f609682c35967ee64ba2b26d6015eb74474cbd0b3f';
  v_existing text;
begin
  if to_regclass('public.r12_schema_migrations') is null then
    raise exception 'Migration ledger is missing; no registration was written';
  end if;
  if to_regprocedure('public.club_list_member_summaries(uuid)') is null
     or to_regprocedure('public.club_list_unlinked_membership_customers(uuid)') is null
     or to_regprocedure('public.club_list_member_directory_access_facts(uuid)') is null then
    raise exception 'Current-membership selection functions are missing; no registration was written';
  end if;
  if position('ms.ends_at is null or ms.ends_at>now()' in pg_get_functiondef('public.club_list_member_summaries(uuid)'::regprocedure))=0
     or position('m.ends_at is null or m.ends_at>now()' in pg_get_functiondef('public.club_list_unlinked_membership_customers(uuid)'::regprocedure))=0
     or position('m.ends_at is null or m.ends_at>now()' in pg_get_functiondef('public.club_list_member_directory_access_facts(uuid)'::regprocedure))=0 then
    raise exception 'Current-membership selection postflight failed; no registration was written';
  end if;
  select checksum into v_existing from public.r12_schema_migrations where migration_name=v_name;
  if v_existing is not null and v_existing is distinct from v_checksum then
    raise exception 'Current-membership selection checksum conflicts with the committed source';
  end if;
  insert into public.r12_schema_migrations(migration_name,checksum,source,note)
  values(v_name,v_checksum,'manual-forward-release','Current eligible membership is prioritised in member dashboard and directory access summaries')
  on conflict(migration_name) do nothing;
  if not exists(select 1 from public.r12_schema_migrations where migration_name=v_name and checksum=v_checksum) then
    raise exception 'Current-membership selection ledger registration did not persist';
  end if;
end;
$register$;
commit;
