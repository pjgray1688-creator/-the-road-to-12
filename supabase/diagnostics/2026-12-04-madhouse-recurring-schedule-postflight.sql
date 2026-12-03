-- Read-only postflight for the additive recurring schedule staging migration.
do $$
begin
  if to_regclass('public.club_membership_schedule_imports') is null
    or to_regclass('public.club_membership_schedule_import_rows') is null
    or to_regclass('public.club_membership_collection_handovers') is null then
    raise exception 'Recurring schedule staging tables are missing';
  end if;
  if to_regprocedure('public.club_stage_membership_schedule_import(uuid,text,text,jsonb)') is null
    or to_regprocedure('public.club_approve_membership_schedule_import(uuid,uuid,text)') is null
    or to_regprocedure('public.club_record_membership_collection_handover(uuid,text,timestamptz,uuid,boolean,text,boolean)') is null
    or to_regprocedure('public.club_record_membership_collection_handover_reconciled(uuid,text,timestamptz,uuid,text,text,boolean)') is null
    or to_regprocedure('public.club_record_first_membership_collection_verification(uuid,uuid,text,text)') is null
    or to_regprocedure('public.club_suspend_membership_collections(uuid,text)') is null
    or to_regprocedure('public.club_resume_membership_collections(uuid,text)') is null
    or to_regprocedure('public.club_materialize_membership_schedule_row(uuid,uuid,text,text,boolean)') is null
    or to_regprocedure('public.club_reverse_membership_schedule_materialization(uuid,uuid,text)') is null then
    raise exception 'Recurring schedule staging functions are missing';
  end if;
  if has_function_privilege('anon','public.club_stage_membership_schedule_import(uuid,text,text,jsonb)','EXECUTE')
    or has_function_privilege('anon','public.club_approve_membership_schedule_import(uuid,uuid,text)','EXECUTE')
    or has_function_privilege('anon','public.club_record_membership_collection_handover_reconciled(uuid,text,timestamptz,uuid,text,text,boolean)','EXECUTE')
    or has_function_privilege('anon','public.club_record_first_membership_collection_verification(uuid,uuid,text,text)','EXECUTE')
    or has_function_privilege('anon','public.club_suspend_membership_collections(uuid,text)','EXECUTE')
    or has_function_privilege('anon','public.club_resume_membership_collections(uuid,text)','EXECUTE')
    or has_function_privilege('anon','public.club_materialize_membership_schedule_row(uuid,uuid,text,text,boolean)','EXECUTE')
    or has_function_privilege('anon','public.club_reverse_membership_schedule_materialization(uuid,uuid,text)','EXECUTE') then
    raise exception 'Anonymous users can execute recurring schedule staging functions';
  end if;
  if not has_function_privilege('authenticated','public.club_stage_membership_schedule_import(uuid,text,text,jsonb)','EXECUTE')
    or not has_function_privilege('authenticated','public.club_approve_membership_schedule_import(uuid,uuid,text)','EXECUTE')
    or not has_function_privilege('authenticated','public.club_record_membership_collection_handover_reconciled(uuid,text,timestamptz,uuid,text,text,boolean)','EXECUTE')
    or not has_function_privilege('authenticated','public.club_record_first_membership_collection_verification(uuid,uuid,text,text)','EXECUTE')
    or not has_function_privilege('authenticated','public.club_suspend_membership_collections(uuid,text)','EXECUTE')
    or not has_function_privilege('authenticated','public.club_resume_membership_collections(uuid,text)','EXECUTE')
    or not has_function_privilege('authenticated','public.club_materialize_membership_schedule_row(uuid,uuid,text,text,boolean)','EXECUTE')
    or not has_function_privilege('authenticated','public.club_reverse_membership_schedule_materialization(uuid,uuid,text)','EXECUTE')
    or has_function_privilege('authenticated','public.club_record_membership_collection_handover(uuid,text,timestamptz,uuid,boolean,text,boolean)','EXECUTE') then
    raise exception 'Authenticated manager RPC grants are missing';
  end if;
  if not has_function_privilege('service_role','public.club_claim_due_gocardless_collections(integer,text,integer)','EXECUTE')
    or not has_function_privilege('service_role','public.club_flag_gocardless_charge_date_mismatch(uuid,date,date)','EXECUTE')
    or has_function_privilege('authenticated','public.club_claim_due_gocardless_collections(integer,text,integer)','EXECUTE')
    or has_function_privilege('anon','public.club_claim_due_gocardless_collections(integer,text,integer)','EXECUTE') then
    raise exception 'GoCardless collection worker RPC permissions are incorrect';
  end if;
  if (select count(*) from public.club_membership_schedule_imports) <> 0
    or (select count(*) from public.club_membership_schedule_import_rows) <> 0
    or (select count(*) from public.club_membership_collection_handovers) <> 0 then
    raise exception 'Schedule staging tables must be empty before launch handover';
  end if;
end $$;

select 'schedule_imports' as check_name, count(*) as row_count from public.club_membership_schedule_imports
union all select 'schedule_rows',count(*) from public.club_membership_schedule_import_rows
union all select 'collection_handovers',count(*) from public.club_membership_collection_handovers;
