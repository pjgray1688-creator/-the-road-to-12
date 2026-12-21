-- Run only after 2026-12-21-madhouse-expired-coverage-alerts.sql succeeds.
begin;
set local lock_timeout='5s';
set local statement_timeout='30s';
do $register$
declare
  v_name constant text:='supabase/migrations/2026-12-21-madhouse-expired-coverage-alerts.sql';
  v_checksum constant text:='7ce9899715ef7c60fd651ae53841a74b1af7a26303c8bc920fbefc044956b9fb';
  v_existing text;
  v_def text;
  v_first_ended_predicate integer;
begin
  if to_regclass('public.r12_schema_migrations') is null
     or to_regprocedure('public.club_get_madhouse_operations_dashboard(uuid)') is null then
    raise exception 'Dashboard function or migration ledger is missing';
  end if;
  v_def:=pg_get_functiondef('public.club_get_madhouse_operations_dashboard(uuid)'::regprocedure);
  v_first_ended_predicate:=strpos(v_def,'m.ended_at is null');
  if position('expired_passes' in v_def)=0
     or position('vp.kind=''membership''' in v_def)=0
     or position('vm.status=''active'' and vm.ended_at is null and vm.starts_at<=now()' in v_def)=0
     or position('vp.is_lifetime or vm.ends_at is null or vm.ends_at>now()' in v_def)=0
     or v_first_ended_predicate=0
     or strpos(substr(v_def,v_first_ended_predicate+1),'m.ended_at is null')=0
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
