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
    or to_regprocedure('public.club_confirm_collection(uuid,uuid)') is null
    or to_regprocedure('public.club_allocate_supplier_units(uuid,uuid,uuid,integer)') is null
    or to_regclass('public.club_notification_ready_once_uq') is null then
    raise exception 'Supplier shelf readiness prerequisites changed';
  end if;
  if position('where' in lower(pg_get_indexdef('public.club_notification_ready_once_uq'::regclass)))=0
    or position('order_ready_for_collection' in lower(pg_get_indexdef('public.club_notification_ready_once_uq'::regclass)))=0 then
    raise exception 'Order-ready notification index predicate changed';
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

-- The dedupe index is partial. PostgreSQL requires its predicate in the
-- conflict target; omitting it raises 42P10 and rolls back shelf confirmation.
-- Patch both notification writers while retaining the same dedupe key.
do $notification_conflict_target$
declare signature text; definition text; corrected text; old_count integer;
begin
  foreach signature in array array[
    'public.club_confirm_supplier_shelf_ready(uuid,uuid)',
    'public.club_allocate_supplier_units(uuid,uuid,uuid,integer)'
  ] loop
    select pg_get_functiondef(signature::regprocedure) into definition;
    select count(*) into old_count
    from regexp_matches(definition,
      'on[[:space:]]+conflict[[:space:]]*\([[:space:]]*order_id[[:space:]]*,[[:space:]]*event_type[[:space:]]*\)[[:space:]]+do[[:space:]]+nothing','gi');
    corrected:=regexp_replace(definition,
      'on[[:space:]]+conflict[[:space:]]*\([[:space:]]*order_id[[:space:]]*,[[:space:]]*event_type[[:space:]]*\)[[:space:]]+do[[:space:]]+nothing',
      'ON CONFLICT (order_id,event_type) WHERE event_type = ''order_ready_for_collection'' DO NOTHING','gi');
    if old_count>0 then
      execute corrected;
    elsif position('ON CONFLICT (order_id,event_type) WHERE event_type = ''order_ready_for_collection'' DO NOTHING' in upper(definition))=0 then
      raise exception 'Order-ready notification conflict target changed in %',signature;
    end if;
  end loop;
end;
$notification_conflict_target$;

do $postflight$
declare definition text; manual_definition text; scan_definition text; order_definition text; allocation_definition text;
begin
  select pg_get_functiondef('public.club_confirm_supplier_shelf_ready(uuid,uuid)'::regprocedure) into definition;
  select pg_get_functiondef('public.club_collect_supplier_demand(uuid,uuid)'::regprocedure),
    pg_get_functiondef('public.club_confirm_collection_by_code(uuid,text,uuid)'::regprocedure),
    pg_get_functiondef('public.club_confirm_collection(uuid,uuid)'::regprocedure),
    pg_get_functiondef('public.club_allocate_supplier_units(uuid,uuid,uuid,integer)'::regprocedure)
    into manual_definition,scan_definition,order_definition,allocation_definition;
  if position('d.status=''received'' and d.quantity_received>=d.quantity_required and d.quantity_allocated>=d.quantity_required' in definition)=0
    or position('d.status=''cancelled'' then raise exception' in definition)=0
    or position('Only paid customer orders can be placed on the shelf' in definition)=0
    or position('order_ready_for_collection' in definition)=0
    or position('Only paid customer orders can be collected' in manual_definition)=0
    or position('Only paid customer orders can be collected' in scan_definition)=0
    or position('Only paid customer orders can be collected' in order_definition)=0
    or position('WHERE EVENT_TYPE = ''ORDER_READY_FOR_COLLECTION'' DO NOTHING' in upper(definition))=0
    or position('WHERE EVENT_TYPE = ''ORDER_READY_FOR_COLLECTION'' DO NOTHING' in upper(allocation_definition))=0 then
    raise exception 'Legacy shelf compatibility is incomplete or notification guard was lost';
  end if;
end;
$postflight$;

commit;
