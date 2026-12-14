-- Register only after both source migrations have been applied successfully.
begin;

do $preflight$
declare
  v_pass text := 'supabase/migrations/2026-12-14-madhouse-pass-confirmation-venues.sql';
  v_health text := 'supabase/migrations/2026-12-14-madhouse-health-screening-documents.sql';
  v_pass_sha text := '90a43021edbbe8424cbb954ce9be7e3bc21cfd333ac03f87f0ce016ba33518c3';
  v_health_sha text := '37c2582e215369918add34608423295b99dd1923abda623c4f9782f4060de49b';
  v_split text := 'supabase/migrations/2026-12-15-madhouse-balance-card-split.sql';
  v_split_sha text := '8370dab5c80602dadbad993ffa71fc3e7286147bcc379fdf053827a946ca2904';
begin
  if to_regclass('public.r12_schema_migrations') is null then
    raise exception 'R12 migration ledger is unavailable';
  end if;
  if to_regclass('public.club_madhouse_health_processing_policy') is null
     or to_regclass('public.club_madhouse_health_screening_versions') is null
     or to_regclass('public.club_madhouse_health_screening_records') is null
     or to_regclass('public.club_madhouse_health_document_access_log') is null
     or to_regprocedure('public.club_get_current_madhouse_health_screening(uuid)') is null
     or to_regprocedure('public.club_record_madhouse_health_screening(uuid,uuid,uuid,uuid,uuid,boolean,boolean,text,text,text)') is null
     or to_regprocedure('public.club_get_my_madhouse_health_documents(uuid,text)') is null
     or to_regprocedure('public.club_attach_madhouse_health_screening_to_join(uuid,uuid)') is null
     or to_regprocedure('public.club_purge_madhouse_health_screenings()') is null
     or to_regprocedure('public.club_withdraw_madhouse_health_answer_storage(uuid)') is null
     or to_regprocedure('public.club_queue_madhouse_join_welcome()') is null
     or to_regprocedure('public.club_begin_stripe_commerce_split_attempt(uuid,uuid,jsonb,integer,text)') is null then
    raise exception 'Madhouse health and pass-email migration effects are incomplete';
  end if;
  if not exists (
    select 1 from pg_trigger t join pg_class c on c.oid=t.tgrelid join pg_namespace n on n.oid=c.relnamespace
    where n.nspname='public' and c.relname='club_membership_join_requests'
      and t.tgname='club_madhouse_join_welcome' and not t.tgisinternal
  ) then raise exception 'Canonical Madhouse welcome trigger is absent'; end if;
  if position('future_locations' in pg_get_functiondef('public.club_queue_madhouse_join_welcome()'::regprocedure))=0
     or position('club_entitlement_grants' in pg_get_functiondef('public.club_queue_madhouse_join_welcome()'::regprocedure))=0 then
    raise exception 'Madhouse pass-email venue implementation is not installed';
  end if;
  if not (select relrowsecurity from pg_class where oid='public.club_madhouse_health_screening_records'::regclass)
     or has_table_privilege('authenticated','public.club_madhouse_health_screening_records','select')
     or has_table_privilege('authenticated','public.club_madhouse_health_document_access_log','select')
     or has_function_privilege('anon','public.club_record_madhouse_health_screening(uuid,uuid,uuid,uuid,uuid,boolean,boolean,text,text,text)','execute')
     or has_function_privilege('authenticated','public.club_record_madhouse_health_screening(uuid,uuid,uuid,uuid,uuid,boolean,boolean,text,text,text)','execute')
     or not has_function_privilege('service_role','public.club_record_madhouse_health_screening(uuid,uuid,uuid,uuid,uuid,boolean,boolean,text,text,text)','execute')
     or not has_function_privilege('authenticated','public.club_get_my_madhouse_health_documents(uuid,text)','execute') then
    raise exception 'Madhouse health-data access controls are incomplete';
  end if;
  if exists(select 1 from public.r12_schema_migrations where migration_name=v_pass and checksum is distinct from v_pass_sha)
     or exists(select 1 from public.r12_schema_migrations where migration_name=v_health and checksum is distinct from v_health_sha)
     or exists(select 1 from public.r12_schema_migrations where migration_name=v_split and checksum is distinct from v_split_sha) then
    raise exception 'A Madhouse migration ledger name already has a different checksum';
  end if;
end;
$preflight$;

insert into public.r12_schema_migrations(migration_name,checksum,source,note)
values
 ('supabase/migrations/2026-12-14-madhouse-health-screening-documents.sql','37c2582e215369918add34608423295b99dd1923abda623c4f9782f4060de49b','manual-sql-editor','Reviewed Madhouse health screening, private documents, and security gates'),
 ('supabase/migrations/2026-12-14-madhouse-pass-confirmation-venues.sql','90a43021edbbe8424cbb954ce9be7e3bc21cfd333ac03f87f0ce016ba33518c3','manual-sql-editor','Canonical pass purchase venue eligibility in welcome email'),
 ('supabase/migrations/2026-12-15-madhouse-balance-card-split.sql','8370dab5c80602dadbad993ffa71fc3e7286147bcc379fdf053827a946ca2904','manual-sql-editor','Member Shop Balance plus Stripe card split on canonical holds')
on conflict(migration_name) do nothing;

do $postflight$
begin
  if (select count(*) from public.r12_schema_migrations where
      (migration_name='supabase/migrations/2026-12-14-madhouse-health-screening-documents.sql' and checksum='37c2582e215369918add34608423295b99dd1923abda623c4f9782f4060de49b')
      or (migration_name='supabase/migrations/2026-12-14-madhouse-pass-confirmation-venues.sql' and checksum='90a43021edbbe8424cbb954ce9be7e3bc21cfd333ac03f87f0ce016ba33518c3')
      or (migration_name='supabase/migrations/2026-12-15-madhouse-balance-card-split.sql' and checksum='8370dab5c80602dadbad993ffa71fc3e7286147bcc379fdf053827a946ca2904')) <> 3 then
    raise exception 'Madhouse migration ledger registration postflight failed';
  end if;
end;
$postflight$;

commit;
