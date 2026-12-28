-- Allow staff to confirm shelf placement for older supplier demands whose
-- received/allocated quantities were recorded before batch receipt ledgers
-- existed. This records physical shelf placement only; it never fabricates
-- receipt, allocation, payment or collection evidence.
begin;
set local lock_timeout='5s';

do $preflight$
begin
  if to_regprocedure('public.club_confirm_supplier_shelf_ready(uuid,uuid)') is null
    or to_regclass('public.club_supplier_demand') is null
    or to_regclass('public.club_supplier_allocations') is null
    or to_regclass('public.club_orders') is null
    or to_regprocedure('public.club_collect_supplier_demand(uuid,uuid)') is null
    or to_regprocedure('public.club_confirm_collection_by_code(uuid,text,uuid)') is null
    or to_regprocedure('public.club_confirm_collection(uuid,uuid)') is null then
    raise exception 'Supplier shelf readiness prerequisites changed';
  end if;
end;
$preflight$;

do $legacy_shelf_guard$
declare definition text; needle text; replacement text; already text;
begin
  select pg_get_functiondef('public.club_confirm_supplier_shelf_ready(uuid,uuid)'::regprocedure) into definition;
  needle:='if d.batch_id is null or received<d.quantity_required or allocated<d.quantity_required then';
  replacement:='if not (d.batch_id is null and d.status=''received'' and d.quantity_received>=d.quantity_required and d.quantity_allocated>=d.quantity_required) and (received<d.quantity_required or allocated<d.quantity_required) then';
  already:='if not (d.batch_id is null and d.status=''received'' and d.quantity_received>=d.quantity_required and d.quantity_allocated>=d.quantity_required) and (received<d.quantity_required or allocated<d.quantity_required) then';
  if position(already in definition)>0 then
    null;
  elsif position(needle in definition)>0 then
    definition:=replace(definition,needle,replacement);
    execute definition;
  else
    raise exception 'Supplier shelf receipt/allocation guard changed; refusing compatibility patch';
  end if;
end;
$legacy_shelf_guard$;

-- Fulfilment remains unavailable for cancelled, unpaid or abandoned orders,
-- even when an old supplier-demand row still contains received quantities.
do $paid_order_guards$
declare definition text; needle text; replacement text;
begin
  select pg_get_functiondef('public.club_confirm_supplier_shelf_ready(uuid,uuid)'::regprocedure) into definition;
  needle:='if d.status=''cancelled'' then raise exception ''Cancelled allocation cannot be placed on the shelf'' using errcode=''22023''; end if;';
  replacement:=needle||' if not exists(select 1 from public.club_orders order_row where order_row.id=d.order_id and order_row.organisation_id=p_organisation_id and order_row.status in (''paid'',''fulfilled'')) then raise exception ''Only paid customer orders can be placed on the shelf'' using errcode=''22023''; end if;';
  if position(replacement in definition)=0 then
    if position(needle in definition)=0 then raise exception 'Shelf payment guard anchor changed'; end if;
    execute replace(definition,needle,replacement);
  end if;

  select pg_get_functiondef('public.club_collect_supplier_demand(uuid,uuid)'::regprocedure) into definition;
  needle:='if d.status=''collected'' then return to_jsonb(d); end if;';
  replacement:=needle||' if not exists(select 1 from public.club_orders order_row where order_row.id=d.order_id and order_row.organisation_id=p_organisation_id and order_row.status in (''paid'',''fulfilled'')) then raise exception ''Only paid customer orders can be collected'' using errcode=''22023''; end if;';
  if position(replacement in definition)=0 then
    if position(needle in definition)=0 then raise exception 'Manual collection payment guard anchor changed'; end if;
    execute replace(definition,needle,replacement);
  end if;

  select pg_get_functiondef('public.club_confirm_collection_by_code(uuid,text,uuid)'::regprocedure) into definition;
  needle:='if d.status=''collected'' then return jsonb_build_object(''status'',''already_collected'',''demand_id'',d.id); end if;';
  replacement:=needle||' if not exists(select 1 from public.club_orders order_row where order_row.id=d.order_id and order_row.organisation_id=p_organisation_id and order_row.status in (''paid'',''fulfilled'')) then raise exception ''Only paid customer orders can be collected'' using errcode=''22023''; end if;';
  if position(replacement in definition)=0 then
    if position(needle in definition)=0 then raise exception 'Scanned collection payment guard anchor changed'; end if;
    execute replace(definition,needle,replacement);
  end if;

  select pg_get_functiondef('public.club_confirm_collection(uuid,uuid)'::regprocedure) into definition;
  needle:='perform 1 from public.club_supplier_demand where organisation_id=p_organisation_id and order_id=p_order_id for update;';
  replacement:='if not exists(select 1 from public.club_orders order_row where order_row.id=p_order_id and order_row.organisation_id=p_organisation_id and order_row.status in (''paid'',''fulfilled'')) then raise exception ''Only paid customer orders can be collected'' using errcode=''22023''; end if; '||needle;
  if position(replacement in definition)=0 then
    if position(needle in definition)=0 then raise exception 'Order collection payment guard anchor changed'; end if;
    execute replace(definition,needle,replacement);
  end if;
end;
$paid_order_guards$;

do $postflight$
declare definition text; manual_definition text; scan_definition text; order_definition text;
begin
  select pg_get_functiondef('public.club_confirm_supplier_shelf_ready(uuid,uuid)'::regprocedure) into definition;
  select pg_get_functiondef('public.club_collect_supplier_demand(uuid,uuid)'::regprocedure),
    pg_get_functiondef('public.club_confirm_collection_by_code(uuid,text,uuid)'::regprocedure),
    pg_get_functiondef('public.club_confirm_collection(uuid,uuid)'::regprocedure)
    into manual_definition,scan_definition,order_definition;
  if position('d.status=''received'' and d.quantity_received>=d.quantity_required and d.quantity_allocated>=d.quantity_required' in definition)=0
    or position('d.status=''cancelled'' then raise exception' in definition)=0
    or position('Only paid customer orders can be placed on the shelf' in definition)=0
    or position('order_ready_for_collection' in definition)=0
    or position('Only paid customer orders can be collected' in manual_definition)=0
    or position('Only paid customer orders can be collected' in scan_definition)=0
    or position('Only paid customer orders can be collected' in order_definition)=0 then
    raise exception 'Legacy shelf compatibility is incomplete or notification guard was lost';
  end if;
end;
$postflight$;

commit;
