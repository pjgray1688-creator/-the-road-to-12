-- Read-only checks for the supplier order list, cost details and cycle append.
do $postflight$
declare demand_definition text; prepare_definition text;
begin
  if to_regprocedure('public.club_list_supplier_demand(uuid)') is null
     or to_regprocedure('public.club_list_supplier_order_batches(uuid)') is null
     or to_regprocedure('public.club_get_supplier_order_batch(uuid,uuid)') is null
     or to_regprocedure('public.club_prepare_supplier_cycle(uuid,uuid,timestamptz)') is null
     or to_regprocedure('public.club_mark_supplier_ordered_with_reference(uuid,uuid,text)') is null
     or not exists(select 1 from information_schema.columns where table_schema='public' and table_name='club_supplier_order_batches' and column_name='supplier_order_reference') then
    raise exception 'Supplier cycle ordering RPC contract is incomplete';
  end if;
  if not has_function_privilege('authenticated','public.club_list_supplier_demand(uuid)','EXECUTE')
     or not has_function_privilege('authenticated','public.club_list_supplier_order_batches(uuid)','EXECUTE')
     or not has_function_privilege('authenticated','public.club_get_supplier_order_batch(uuid,uuid)','EXECUTE')
     or not has_function_privilege('authenticated','public.club_prepare_supplier_cycle(uuid,uuid,timestamptz)','EXECUTE')
     or not has_function_privilege('authenticated','public.club_mark_supplier_ordered_with_reference(uuid,uuid,text)','EXECUTE')
     or has_function_privilege('authenticated','public.club_mark_supplier_ordered(uuid,uuid)','EXECUTE')
     or has_function_privilege('anon','public.club_prepare_supplier_cycle(uuid,uuid,timestamptz)','EXECUTE') then
    raise exception 'Supplier cycle ordering grants are incorrect';
  end if;
  select pg_get_functiondef('public.club_list_supplier_demand(uuid)'::regprocedure) into demand_definition;
  if position('supplier_cost_ex_vat_minor' in demand_definition)=0
     or position('supplied_vat_rate' in demand_definition)=0 then
    raise exception 'Supplier demand results do not expose the verified cost and VAT fields';
  end if;
  select pg_get_functiondef('public.club_prepare_supplier_cycle(uuid,uuid,timestamptz)'::regprocedure) into prepare_definition;
  if position('pending_customer_lines' in prepare_definition)=0
     or position('batch_id is null' in prepare_definition)=0
     or position('paid' in prepare_definition)=0
     or position('fulfilled' in prepare_definition)=0 then
    raise exception 'Supplier cycle idempotency / demand eligibility postflight failed';
  end if;
end;
$postflight$;

select 'Supplier ordering cycle, cost and idempotency contracts verified' as result;
