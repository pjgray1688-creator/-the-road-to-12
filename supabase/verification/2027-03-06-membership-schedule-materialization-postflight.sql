-- Run only against the isolated test database or as a reviewed deployment postflight.
do $$
declare materialize_oid oid:=to_regprocedure('public.club_materialize_membership_schedule_row(uuid,uuid,text,text,boolean)');
  reverse_oid oid:=to_regprocedure('public.club_reverse_membership_schedule_materialization(uuid,uuid,text)');
  handover_oid oid:=to_regprocedure('public.club_record_membership_collection_handover_reconciled(uuid,text,timestamptz,uuid,text,text,boolean)');
  resume_oid oid:=to_regprocedure('public.club_resume_membership_collections(uuid,text)');
begin
  if to_regclass('public.club_membership_schedule_materializations') is null
    or to_regclass('public.club_membership_billing_arrangements') is null
    or to_regclass('public.club_membership_billing_obligations') is null
    or materialize_oid is null or reverse_oid is null or handover_oid is null or resume_oid is null then
    raise exception 'Membership schedule materialization schema is incomplete';
  end if;
  if not has_function_privilege('authenticated',materialize_oid,'EXECUTE')
    or not has_function_privilege('authenticated',reverse_oid,'EXECUTE')
    or not has_function_privilege('authenticated',handover_oid,'EXECUTE')
    or not has_function_privilege('authenticated',resume_oid,'EXECUTE')
    or has_function_privilege('anon',materialize_oid,'EXECUTE')
    or has_function_privilege('anon',resume_oid,'EXECUTE')
    or exists(select 1 from pg_proc p cross join lateral aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) acl
      where p.oid=materialize_oid and acl.grantee=0 and acl.privilege_type='EXECUTE')
    or has_function_privilege('authenticated','public.club_record_membership_collection_handover(uuid,text,timestamptz,uuid,boolean,text,boolean)','EXECUTE') then
    raise exception 'Membership schedule materialization privileges are unsafe';
  end if;
  if not exists(select 1 from pg_policies where schemaname='public' and tablename='club_membership_schedule_materializations'
    and policyname='club_membership_schedule_materializations_manager_read') then
    raise exception 'Schedule materialization manager read policy is missing';
  end if;
  if not exists(select 1 from pg_indexes where schemaname='public' and indexname='club_billing_imported_schedule_row_uq')
    or not exists(select 1 from pg_indexes where schemaname='public' and indexname='club_billing_obligation_imported_schedule_row_uq') then
    raise exception 'Schedule materialization idempotency indexes are missing';
  end if;
end; $$;
