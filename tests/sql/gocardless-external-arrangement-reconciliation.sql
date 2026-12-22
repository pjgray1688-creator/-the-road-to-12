begin;
do $$
declare
  v_register oid := to_regprocedure('public.club_import_verified_gocardless_arrangement(uuid,uuid,uuid,uuid,text,text,text,text,integer,text,text,timestamptz,text)');
  v_settled oid := to_regprocedure('public.club_import_verified_gocardless_payment(uuid,uuid,uuid,text,text,text,integer,text,date,timestamptz,timestamptz,timestamptz,text)');
  v_pending oid := to_regprocedure('public.club_register_gocardless_pending_payment(uuid,uuid,uuid,text,text,text,integer,text,date,timestamptz,text)');
  v_link oid := to_regprocedure('public.club_link_verified_gocardless_arrangement(uuid,uuid,uuid,text,text,text,text,text)');
  v_claim oid := to_regprocedure('public.club_claim_due_gocardless_collections(integer,text,integer)');
  v_payment_event oid := to_regprocedure('public.club_reconcile_gocardless_collection_event(text,text,text,timestamptz,text,boolean)');
  v_mandate_event oid := to_regprocedure('public.club_reconcile_gocardless_mandate_event(text,text,text,timestamptz)');
begin
  if v_register is null or v_settled is null or v_pending is null or v_link is null or v_claim is null or v_payment_event is null or v_mandate_event is null then
    raise exception 'GoCardless reconciliation function dependency is missing';
  end if;
  if not has_function_privilege('service_role',v_register,'EXECUTE') or not has_function_privilege('service_role',v_settled,'EXECUTE') or not has_function_privilege('service_role',v_pending,'EXECUTE')
     or has_function_privilege('authenticated',v_register,'EXECUTE') or has_function_privilege('anon',v_register,'EXECUTE')
     or has_function_privilege('authenticated',v_pending,'EXECUTE') or has_function_privilege('anon',v_pending,'EXECUTE') then
    raise exception 'GoCardless service RPC grants are broader or narrower than expected';
  end if;
  if (select prosecdef from pg_proc where oid=v_register) is distinct from true
     or (select prosecdef from pg_proc where oid=v_settled) is distinct from true
     or (select prosecdef from pg_proc where oid=v_pending) is distinct from true
     or (select proconfig from pg_proc where oid=v_pending) is distinct from array['search_path=pg_catalog, public']::text[] then
    raise exception 'GoCardless service RPC security metadata is incorrect';
  end if;
  if position('a.collection_control=''r12''' in pg_get_functiondef(v_claim))=0
     or position('where a.collection_control=''r12''' in pg_get_functiondef(v_payment_event))=0
     or position('collection_control=''external'' then ''blocked''' in pg_get_functiondef(v_payment_event))=0
     or position('collection_control=''external''' in pg_get_functiondef(v_mandate_event))=0
     or position('collection_status=''blocked''' in pg_get_functiondef(v_link))=0 then
    raise exception 'GoCardless external isolation checks failed (claim %, event-r12 %, event-external %, mandate-external %, link %)',
      position('a.collection_control=''r12''' in pg_get_functiondef(v_claim))>0,
      position('where a.collection_control=''r12''' in pg_get_functiondef(v_payment_event))>0,
      position('collection_control=''external'' then ''blocked''' in pg_get_functiondef(v_payment_event))>0,
      position('collection_control=''external''' in pg_get_functiondef(v_mandate_event))>0,
      position('collection_status=''blocked''' in pg_get_functiondef(v_link))>0;
  end if;
  if not exists(select 1 from pg_indexes where schemaname='public' and indexname='club_billing_obligation_gc_payment_uq' and indexdef ilike '%UNIQUE INDEX%provider_payment_reference%where (provider_payment_reference is not null)%')
     or not exists(select 1 from pg_indexes where schemaname='public' and indexname='club_billing_gc_plan_reference_uq' and indexdef ilike '%UNIQUE INDEX%(organisation_id, provider_account_key, provider_plan_reference)%') then
    raise exception 'GoCardless provider reference uniqueness indexes are missing';
  end if;
end;
$$;
rollback;
