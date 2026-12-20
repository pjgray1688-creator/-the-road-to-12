-- Run after the operations migration's transaction and embedded postflight pass.
-- This block verifies the installed function definitions, tenant/venue scope,
-- credential-view permissions and exact migration checksum before registration.
begin;
set local lock_timeout='5s';
set local statement_timeout='30s';

do $register_madhouse_operations$
declare
  v_name constant text:='supabase/migrations/2026-12-20-madhouse-club-operations-dashboard-and-credential-view.sql';
  v_checksum constant text:='eb38796c527f738e65172904eb425424f7c764d13865f5f2fa6573ab93202e7b';
  v_existing text;
  v_dashboard text;
  v_credentials text;
begin
  if to_regclass('public.r12_schema_migrations') is null
     or to_regprocedure('public.club_get_madhouse_operations_dashboard(uuid)') is null
     or to_regprocedure('public.club_reveal_existing_member_access_credentials(uuid,uuid)') is null then
    raise exception 'Madhouse operations migration prerequisites or ledger are missing';
  end if;
  v_dashboard:=pg_get_functiondef('public.club_get_madhouse_operations_dashboard(uuid)'::regprocedure);
  v_credentials:=pg_get_functiondef('public.club_reveal_existing_member_access_credentials(uuid,uuid)'::regprocedure);
  if position('o.next_due_at>=now()-interval ''7 days'' and o.next_due_at<=now()' in v_dashboard)=0
     or position('club_location_authorized(p_organisation_id,permitted_location.id)' in v_dashboard)=0
     or position('club_capability_allowed(p_organisation_id,auth.uid(),''members.view'')' in v_dashboard)=0
     or position('club_capability_allowed(p_organisation_id,auth.uid(),''payments.take'')' in v_dashboard)=0
     or position('access.credentials_viewed' in v_credentials)=0
     or position('club_ensure_person_access_credentials' in v_credentials)>0
     or position('club_capability_allowed(p_organisation_id,auth.uid(),''members.link_account'')' in v_credentials)=0
     or not has_function_privilege('authenticated','public.club_get_madhouse_operations_dashboard(uuid)','execute')
     or has_function_privilege('anon','public.club_get_madhouse_operations_dashboard(uuid)','execute')
     or not has_function_privilege('authenticated','public.club_reveal_existing_member_access_credentials(uuid,uuid)','execute')
     or has_function_privilege('anon','public.club_reveal_existing_member_access_credentials(uuid,uuid)','execute') then
    raise exception 'Madhouse operations window, venue, audit, or permission postflight failed';
  end if;
  if not (select p.prosecdef and exists(select 1 from unnest(coalesce(p.proconfig,'{}')) cfg where replace(cfg,' ','')='search_path=pg_catalog,public')
      from pg_proc p where p.oid='public.club_get_madhouse_operations_dashboard(uuid)'::regprocedure)
     or not (select p.prosecdef and exists(select 1 from unnest(coalesce(p.proconfig,'{}')) cfg where replace(cfg,' ','')='search_path=pg_catalog,public')
      from pg_proc p where p.oid='public.club_reveal_existing_member_access_credentials(uuid,uuid)'::regprocedure) then
    raise exception 'Madhouse operations function security configuration failed';
  end if;
  select checksum into v_existing from public.r12_schema_migrations where migration_name=v_name;
  if v_existing is not null and v_existing<>v_checksum then
    raise exception 'Madhouse operations migration checksum conflict';
  end if;
  insert into public.r12_schema_migrations(migration_name,checksum,source,note)
    values(v_name,v_checksum,'manual-forward-release','Capability and venue scoped Club operations; arrears overview restricted to the preceding seven days')
    on conflict(migration_name) do nothing;
  if not exists(select 1 from public.r12_schema_migrations where migration_name=v_name and checksum=v_checksum) then
    raise exception 'Madhouse operations migration ledger registration failed';
  end if;
end;
$register_madhouse_operations$;

select migration_name,checksum,source,applied_at,note
from public.r12_schema_migrations
where migration_name='supabase/migrations/2026-12-20-madhouse-club-operations-dashboard-and-credential-view.sql';
commit;
