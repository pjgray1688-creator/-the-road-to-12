-- Execute only after the matching forward migration succeeds in full.
begin;
do $register$
declare
  v_name constant text:='supabase/migrations/2026-12-21-02-club-shared-membership-creation-and-conversion.sql';
  v_checksum constant text:='94c48d792525248a8c9fc9fff249dc54779981f6d76d225c27fa96510e24c34e';
  v_search text; v_create text; v_convert text; v_change text; v_individual text;
begin
  if to_regclass('public.r12_schema_migrations') is null then
    raise exception 'Migration ledger is missing; no registration was written';
  end if;
  if to_regprocedure('public.club_search_membership_conversion_candidates(uuid,uuid,text,integer)') is null
     or to_regprocedure('public.club_create_staff_shared_membership(uuid,uuid,uuid,jsonb,date,date,integer,text,text,text)') is null
     or to_regprocedure('public.club_convert_membership_to_shared_with_terms(uuid,uuid,uuid,uuid,uuid,text,integer,text,text)') is null
     or to_regprocedure('public.club_change_shared_membership_product(uuid,uuid,uuid,integer,text,text)') is null
     or to_regprocedure('public.club_convert_shared_membership_to_individual(uuid,uuid,uuid,text)') is null then
    raise exception 'Shared membership workflow postflight is incomplete; no registration was written';
  end if;
  v_search:=pg_get_functiondef('public.club_search_membership_conversion_candidates(uuid,uuid,text,integer)'::regprocedure);
  v_create:=pg_get_functiondef('public.club_create_staff_shared_membership(uuid,uuid,uuid,jsonb,date,date,integer,text,text,text)'::regprocedure);
  v_convert:=pg_get_functiondef('public.club_convert_membership_to_shared_with_terms(uuid,uuid,uuid,uuid,uuid,text,integer,text,text)'::regprocedure);
  v_change:=pg_get_functiondef('public.club_change_shared_membership_product(uuid,uuid,uuid,integer,text,text)'::regprocedure);
  v_individual:=pg_get_functiondef('public.club_convert_shared_membership_to_individual(uuid,uuid,uuid,text)'::regprocedure);
  if position('R12_SHARED_MEMBERSHIP_SEARCH_V1' in v_search)=0
     or position('R12_SHARED_MEMBERSHIP_CREATE_V1' in v_create)=0
     or position('R12_SHARED_MEMBERSHIP_CONVERT_V1' in v_convert)=0
     or position('R12_SHARED_MEMBERSHIP_PRODUCT_CHANGE_V1' in v_change)=0
     or position('R12_SHARED_MEMBERSHIP_TO_INDIVIDUAL_V1' in v_individual)=0
     or position('provider_arrangement_created' in v_create)=0
     or position('provider_arrangement_changed' in v_convert)=0
     or position('provider_arrangement_changed' in v_change)=0
     or position('provider_arrangement_changed' in v_individual)=0 then
    raise exception 'Shared membership implementation markers or preservation guards failed; no registration was written';
  end if;
  if not has_function_privilege('authenticated','public.club_search_membership_conversion_candidates(uuid,uuid,text,integer)','execute')
     or has_function_privilege('anon','public.club_search_membership_conversion_candidates(uuid,uuid,text,integer)','execute')
     or not has_function_privilege('authenticated','public.club_create_staff_shared_membership(uuid,uuid,uuid,jsonb,date,date,integer,text,text,text)','execute')
     or has_function_privilege('anon','public.club_create_staff_shared_membership(uuid,uuid,uuid,jsonb,date,date,integer,text,text,text)','execute')
     or not has_function_privilege('authenticated','public.club_convert_membership_to_shared_with_terms(uuid,uuid,uuid,uuid,uuid,text,integer,text,text)','execute')
     or has_function_privilege('anon','public.club_convert_membership_to_shared_with_terms(uuid,uuid,uuid,uuid,uuid,text,integer,text,text)','execute')
     or not has_function_privilege('authenticated','public.club_change_shared_membership_product(uuid,uuid,uuid,integer,text,text)','execute')
     or has_function_privilege('anon','public.club_change_shared_membership_product(uuid,uuid,uuid,integer,text,text)','execute')
     or not has_function_privilege('authenticated','public.club_convert_shared_membership_to_individual(uuid,uuid,uuid,text)','execute')
     or has_function_privilege('anon','public.club_convert_shared_membership_to_individual(uuid,uuid,uuid,text)','execute') then
    raise exception 'Shared membership function grants failed; no registration was written';
  end if;
  if exists(select 1 from public.r12_schema_migrations where migration_name=v_name and checksum is distinct from v_checksum) then
    raise exception 'A different checksum is already registered for this migration path';
  end if;
  insert into public.r12_schema_migrations(migration_name,checksum,source,note)
  values(v_name,v_checksum,'manual-forward-release','Adds audited staff creation and conversion for Madhouse Couples and Family contracts, searchable holder selection, household roles and safe membership projections. No billing arrangement or provider collection is created or changed.')
  on conflict(migration_name) do nothing;
  if not exists(select 1 from public.r12_schema_migrations where migration_name=v_name and checksum=v_checksum) then
    raise exception 'Shared membership migration registration did not persist';
  end if;
end;
$register$;
commit;

select migration_name,checksum,source,applied_at,note
from public.r12_schema_migrations
where migration_name='supabase/migrations/2026-12-21-02-club-shared-membership-creation-and-conversion.sql';
