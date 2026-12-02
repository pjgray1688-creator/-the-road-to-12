-- Normalize only unambiguous GoCardless provider references retained in the
-- original ClubManager import rows. The existing RPC requires canonical keys
-- in normalized_values; raw source evidence is preserved unchanged.
begin;

do $preflight$
declare arrangement_rpc text;
begin
  if to_regclass('public.club_member_import_rows') is null
     or to_regclass('public.club_member_import_batches') is null
     or to_regprocedure('public.club_import_mapped_value(jsonb,jsonb,text,text[])') is null then
    raise exception 'GoCardless source-reference normalization prerequisites are missing';
  end if;
  if not exists (
    select 1 from information_schema.columns
    where table_schema='public' and table_name='club_member_import_rows' and column_name='normalized_values' and data_type='jsonb'
  ) or not exists (
    select 1 from information_schema.columns
    where table_schema='public' and table_name='club_member_import_rows' and column_name='raw_values' and data_type='jsonb'
  ) then
    raise exception 'GoCardless source-reference import columns differ from the reviewed schema';
  end if;
  arrangement_rpc:=pg_get_functiondef(to_regprocedure('public.club_import_verified_gocardless_arrangement(uuid,uuid,uuid,uuid,text,text,text,text,integer,text,text,timestamptz,text)'));
  if arrangement_rpc not like '%normalized_values->>''providerCustomerReference''%'
     or arrangement_rpc not like '%normalized_values->>''providerSubscriptionReference''%' then
    raise exception 'GoCardless arrangement RPC no longer validates canonical import references';
  end if;
end;
$preflight$;

do $backfill$
declare changed_rows integer;
begin
  with source_references as (
    select r.id,
      coalesce(nullif(btrim(r.normalized_values->>'providerCustomerReference'),''),
        case when cardinality(refs.customer_refs)=1 then refs.customer_refs[1] end) as customer_ref,
      coalesce(nullif(btrim(r.normalized_values->>'providerSubscriptionReference'),''),
        case when cardinality(refs.mandate_refs)=1 then refs.mandate_refs[1] end) as mandate_ref,
      cardinality(refs.customer_refs) as customer_ref_count,
      cardinality(refs.mandate_refs) as mandate_ref_count,
      nullif(btrim(r.normalized_values->>'providerCustomerReference'),'') as existing_customer_ref,
      nullif(btrim(r.normalized_values->>'providerSubscriptionReference'),'') as existing_mandate_ref
    from public.club_member_import_rows r
    join public.club_member_import_batches b on b.id=r.batch_id and b.organisation_id=r.organisation_id
    cross join lateral (
      select
        array(select distinct value from unnest(array[
          public.club_import_mapped_value(r.raw_values,b.mapping,'providerCustomerReference',array[
            'provider_customer_reference','stripe_customer_id','gocardless_customer_id','go_cardless_customer_id','customer_reference']),
          nullif(btrim(r.raw_values->>'provider_customer_reference'),''),
          nullif(btrim(r.raw_values->>'stripe_customer_id'),''),
          nullif(btrim(r.raw_values->>'gocardless_customer_id'),''),
          nullif(btrim(r.raw_values->>'go_cardless_customer_id'),''),
          nullif(btrim(r.raw_values->>'customer_reference'),'')
        ]::text[]) value where value is not null and value<>'') as customer_refs,
        array(select distinct value from unnest(array[
          public.club_import_mapped_value(r.raw_values,b.mapping,'providerSubscriptionReference',array[
            'provider_subscription_reference','provider_mandate_reference','mandate_reference','gocardless_mandate_id','go_cardless_mandate_id']),
          nullif(btrim(r.raw_values->>'provider_subscription_reference'),''),
          nullif(btrim(r.raw_values->>'provider_mandate_reference'),''),
          nullif(btrim(r.raw_values->>'mandate_reference'),''),
          nullif(btrim(r.raw_values->>'gocardless_mandate_id'),''),
          nullif(btrim(r.raw_values->>'go_cardless_mandate_id'),'')
        ]::text[]) value where value is not null and value<>'') as mandate_refs
    ) refs
    where lower(b.source_system)='clubmanager'
      and lower(b.organisation_id::text)='fa44592a-1593-4ad3-a621-63a4a4bcbceb'
      and r.imported_customer_id is not null
  ), eligible as (
    select * from source_references
    where (existing_customer_ref is not null or customer_ref_count=1)
      and (existing_mandate_ref is not null or mandate_ref_count=1)
      and customer_ref ~ '^CU[A-Za-z0-9_-]+$'
      and mandate_ref ~ '^MD[A-Za-z0-9_-]+$'
      and (existing_customer_ref is null or existing_customer_ref=customer_ref)
      and (existing_mandate_ref is null or existing_mandate_ref=mandate_ref)
  )
  update public.club_member_import_rows r
     set normalized_values = coalesce(r.normalized_values,'{}'::jsonb) || jsonb_strip_nulls(jsonb_build_object(
       'providerCustomerReference',case when nullif(btrim(r.normalized_values->>'providerCustomerReference'),'') is null then e.customer_ref end,
       'providerSubscriptionReference',case when nullif(btrim(r.normalized_values->>'providerSubscriptionReference'),'') is null then e.mandate_ref end
     )), updated_at=now()
    from eligible e
   where r.id=e.id
     and (nullif(btrim(r.normalized_values->>'providerCustomerReference'),'') is null
       or nullif(btrim(r.normalized_values->>'providerSubscriptionReference'),'') is null);
  get diagnostics changed_rows = row_count;
  raise notice 'Normalized unambiguous provider references on % imported source rows; raw evidence was not modified.', changed_rows;
end;
$backfill$;

-- Manager-approved fallback when an imported Club Manager row lacks direct
-- provider IDs but an account-scoped GoCardless customer/mandate metadata
-- MemberId was matched uniquely. The application re-fetches both accounts and
-- the source row before this RPC; the current external-arrangement RPC remains
-- the authority for holder, active membership, account collision and audit.
create or replace function public.club_import_verified_gocardless_arrangement_from_metadata(
  p_actor_user_id uuid,p_organisation_id uuid,p_customer_id uuid,p_membership_id uuid,
  p_account_key text,p_provider_customer_reference text,p_provider_mandate_reference text,
  p_amount_minor integer,p_currency text,p_frequency text,p_next_due_at timestamptz,
  p_legacy_reference text,p_reason text
) returns jsonb
language plpgsql security definer set search_path=pg_catalog,public as $$
declare actor_role text; source_customer_count integer; source_reference_count integer;
  source_household_count integer; source_missing_customer_count integer; conflicting_provider_count integer; changed_rows integer; result jsonb;
begin
  if auth.role() is distinct from 'service_role' or p_actor_user_id is null
     or p_organisation_id is distinct from 'fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid
     or p_account_key not in ('carlton','rotherham')
     or p_provider_customer_reference !~ '^CU[A-Za-z0-9_-]+$'
     or p_provider_mandate_reference !~ '^MD[A-Za-z0-9_-]+$'
     or nullif(btrim(p_legacy_reference),'') is null
     or length(btrim(coalesce(p_reason,''))) not between 10 and 500 then
    raise exception 'GoCardless metadata identity reconciliation input is invalid' using errcode='22023';
  end if;
  select role into actor_role from public.club_members where organisation_id=p_organisation_id
    and user_id=p_actor_user_id and active and role in ('owner','gym_admin');
  if actor_role is null then raise exception 'GoCardless management access is not permitted' using errcode='42501'; end if;

  select count(distinct r.imported_customer_id),count(distinct lower(nullif(btrim(r.normalized_values->>'legacyReference'),''))),
    count(*) filter(where nullif(btrim(r.normalized_values->>'householdReference'),'') is not null
      or nullif(btrim(r.normalized_values->>'responsiblePayerReference'),'') is not null),
    count(*) filter(where r.imported_customer_id is null),
    count(*) filter(where (nullif(btrim(r.normalized_values->>'providerCustomerReference'),'') is not null
        and r.normalized_values->>'providerCustomerReference'<>p_provider_customer_reference)
      or (nullif(btrim(r.normalized_values->>'providerSubscriptionReference'),'') is not null
        and r.normalized_values->>'providerSubscriptionReference'<>p_provider_mandate_reference))
    into source_customer_count,source_reference_count,source_household_count,source_missing_customer_count,conflicting_provider_count
    from public.club_member_import_rows r join public.club_member_import_batches b
      on b.id=r.batch_id and b.organisation_id=r.organisation_id
   where r.organisation_id=p_organisation_id and lower(b.source_system)='clubmanager'
     and lower(nullif(btrim(r.normalized_values->>'legacyReference'),''))=lower(btrim(p_legacy_reference));
  if source_customer_count<>1 or source_reference_count<>1 or source_household_count>0 or source_missing_customer_count>0 or conflicting_provider_count>0
     or not exists(select 1 from public.club_member_import_rows r join public.club_member_import_batches b
       on b.id=r.batch_id and b.organisation_id=r.organisation_id
       where r.organisation_id=p_organisation_id and lower(b.source_system)='clubmanager'
         and r.imported_customer_id=p_customer_id
         and lower(nullif(btrim(r.normalized_values->>'legacyReference'),''))=lower(btrim(p_legacy_reference))) then
    raise exception 'GoCardless metadata identity is not one unambiguous non-household imported customer' using errcode='23514';
  end if;

  update public.club_member_import_rows r
     set normalized_values=coalesce(r.normalized_values,'{}'::jsonb)||jsonb_build_object(
       'providerCustomerReference',p_provider_customer_reference,
       'providerSubscriptionReference',p_provider_mandate_reference),updated_at=now()
    from public.club_member_import_batches b
   where b.id=r.batch_id and b.organisation_id=r.organisation_id
     and r.organisation_id=p_organisation_id and lower(b.source_system)='clubmanager'
     and r.imported_customer_id=p_customer_id
     and lower(nullif(btrim(r.normalized_values->>'legacyReference'),''))=lower(btrim(p_legacy_reference))
     and (nullif(btrim(r.normalized_values->>'providerCustomerReference'),'') is null
       or r.normalized_values->>'providerCustomerReference'=p_provider_customer_reference)
     and (nullif(btrim(r.normalized_values->>'providerSubscriptionReference'),'') is null
       or r.normalized_values->>'providerSubscriptionReference'=p_provider_mandate_reference);
  get diagnostics changed_rows=row_count;
  if changed_rows=0 and not exists(select 1 from public.club_member_import_rows r
    where r.organisation_id=p_organisation_id and r.imported_customer_id=p_customer_id
      and lower(r.normalized_values->>'legacyReference')=lower(btrim(p_legacy_reference))
      and r.normalized_values->>'providerCustomerReference'=p_provider_customer_reference
      and r.normalized_values->>'providerSubscriptionReference'=p_provider_mandate_reference) then
    raise exception 'GoCardless metadata identity references could not be recorded' using errcode='23514';
  end if;

  result:=public.club_import_verified_gocardless_arrangement(
    p_actor_user_id,p_organisation_id,p_customer_id,p_membership_id,p_account_key,
    p_provider_customer_reference,p_provider_mandate_reference,null,p_amount_minor,p_currency,
    p_frequency,p_next_due_at,btrim(p_reason)||' [verified GoCardless metadata MemberId: '||btrim(p_legacy_reference)||']');
  if changed_rows>0 then
    insert into public.club_audit_events(organisation_id,actor_user_id,actor_role,action,target_type,target_id,reason,metadata)
    values(p_organisation_id,p_actor_user_id,actor_role,'gocardless.metadata_identity_reference_recorded',
      'membership_billing_arrangement',(result->>'arrangement_id')::uuid,btrim(p_reason),
      jsonb_build_object('account_key',p_account_key,'source_legacy_reference',btrim(p_legacy_reference),
        'provider_customer_reference',p_provider_customer_reference,'provider_mandate_reference',p_provider_mandate_reference,
        'changed_import_rows',changed_rows,'collection_control','external'));
  end if;
  return result;
end;
$$;
alter function public.club_import_verified_gocardless_arrangement_from_metadata(uuid,uuid,uuid,uuid,text,text,text,integer,text,text,timestamptz,text,text) owner to postgres;
revoke all on function public.club_import_verified_gocardless_arrangement_from_metadata(uuid,uuid,uuid,uuid,text,text,text,integer,text,text,timestamptz,text,text) from public,anon,authenticated;
grant execute on function public.club_import_verified_gocardless_arrangement_from_metadata(uuid,uuid,uuid,uuid,text,text,text,integer,text,text,timestamptz,text,text) to service_role;

do $postflight$
declare fn regprocedure; owner_name text; definer boolean; path text;
begin
  fn:=to_regprocedure('public.club_import_verified_gocardless_arrangement_from_metadata(uuid,uuid,uuid,uuid,text,text,text,integer,text,text,timestamptz,text,text)');
  select r.rolname,p.prosecdef,array_to_string(p.proconfig,',') into owner_name,definer,path
    from pg_proc p join pg_roles r on r.oid=p.proowner where p.oid=fn;
  if fn is null or owner_name<>'postgres' or not definer or path not like '%search_path=pg_catalog, public%'
     or not has_function_privilege('service_role',fn,'EXECUTE')
     or has_function_privilege('authenticated',fn,'EXECUTE') or has_function_privilege('anon',fn,'EXECUTE') then
    raise exception 'GoCardless metadata reconciliation RPC security postflight failed';
  end if;
end;
$postflight$;

commit;
