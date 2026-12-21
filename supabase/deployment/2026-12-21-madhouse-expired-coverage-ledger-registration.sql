-- Run only after 2026-12-21-madhouse-expired-coverage-alerts.sql succeeds.
begin;
set local lock_timeout='5s';
set local statement_timeout='30s';
do $register$
declare
  v_name constant text:='supabase/migrations/2026-12-21-madhouse-expired-coverage-alerts.sql';
  v_checksum constant text:='bcac7a9bb99d30e92bcbda67a8570e30a3d5f86311192a8ccce2ddcfcf683542';
  v_existing text;
  v_def text;
begin
  if to_regclass('public.r12_schema_migrations') is null
     or to_regprocedure('public.club_get_madhouse_operations_dashboard(uuid)') is null then
    raise exception 'Dashboard function or migration ledger is missing';
  end if;
  v_def:=pg_get_functiondef('public.club_get_madhouse_operations_dashboard(uuid)'::regprocedure);
  if position('expired_passes' in v_def)=0
     or position('vm.status=''active'' and vm.starts_at<=now() and (vm.ends_at is null or vm.ends_at>now())' in v_def)=0
     or position('m.ends_at>=now()-interval ''30 days''' in v_def)=0
     or position('club_location_authorized(p_organisation_id,permitted_location.id)' in v_def)=0
     or not has_function_privilege('authenticated','public.club_get_madhouse_operations_dashboard(uuid)','execute')
     or has_function_privilege('anon','public.club_get_madhouse_operations_dashboard(uuid)','execute') then
    raise exception 'Expired coverage dashboard postflight or permissions failed';
  end if;
  select checksum into v_existing from public.r12_schema_migrations where migration_name=v_name;
  if v_existing is not null and v_existing is distinct from v_checksum then
    raise exception 'Expired coverage migration ledger checksum conflict';
  end if;
  insert into public.r12_schema_migrations(migration_name,checksum,source,note)
    values(v_name,v_checksum,'manual-forward-release','Filters expired recurring memberships against all current customer and user-held coverage; reports day/week passes separately')
    on conflict(migration_name) do nothing;
  if not exists(select 1 from public.r12_schema_migrations where migration_name=v_name and checksum=v_checksum) then
    raise exception 'Expired coverage migration registration failed';
  end if;
end;
$register$;
select migration_name,checksum,source,applied_at,note
from public.r12_schema_migrations
where migration_name='supabase/migrations/2026-12-21-madhouse-expired-coverage-alerts.sql';
commit;
