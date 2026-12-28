-- Make the recorded supplier receipt/allocation ledger authoritative for shelf
-- readiness. Keep shelf placement as a deliberate staff action and collection
-- idempotent. No stock or paid order status is modified by this migration.
begin;
set local lock_timeout='5s';

do $preflight$
begin
  if to_regclass('public.club_supplier_demand') is null
    or to_regclass('public.club_supplier_allocations') is null
    or to_regclass('public.club_supplier_receipt_lines') is null
    or to_regclass('public.club_supplier_order_batch_lines') is null
    or to_regclass('public.club_notification_events') is null
    or to_regprocedure('public.club_capability_allowed(uuid,uuid,text)') is null
    or to_regprocedure('public.club_location_authorized(uuid,uuid)') is null then
    raise exception 'Supplier fulfilment prerequisites changed; inspect deployed schema';
  end if;
end;
$preflight$;

-- Supplier allocation may establish that an order can be prepared, but it is
-- not proof that staff placed it on the physical collection shelf. Preserve
-- the old quantity/status transition while deferring the customer event.
do $notification_guard$
declare definition text; normalized_definition text; needle text; replacement text;
begin
  select pg_get_functiondef('public.club_allocate_supplier_units(uuid,uuid,uuid,integer)'::regprocedure) into definition;
  needle:='if ready then insert into public.club_notification_events(organisation_id,user_id,event_type,order_id,payload) values(p_organisation_id,d.user_id,''order_ready_for_collection'',d.order_id,jsonb_build_object(''state'',''queued'')) on conflict(order_id,event_type) do nothing; end if;';
  replacement:='-- Customer notification is queued by confirmed physical shelf placement.';
  if position(needle in definition)>0 then
    execute replace(definition,needle,replacement);
  else
    normalized_definition:=regexp_replace(definition,'[[:space:]]+',' ','g');
    if position('if d.quantity_allocated>=d.quantity_required then update public.club_supplier_demand set status=''received'',updated_at=now() where id=d.id and status not in (''collected'',''cancelled'') returning * into d; end if; return to_jsonb(d);' in normalized_definition)>0
      and position('order_ready_for_collection' in normalized_definition)=0 then
    -- The deployed allocator has already been safely corrected to leave
    -- notification to physical shelf confirmation. Positively verify that
    -- implementation and keep unexpected definitions fail-closed.
      null;
    else
      raise exception 'Supplier allocation notification block changed; refusing shelf-notification correction';
    end if;
  end if;
end;
$notification_guard$;

do $reminder_guard$
declare definition text; needle text; replacement text;
begin
  select pg_get_functiondef('public.club_scan_collection_shelf_reminder(uuid,text,uuid)'::regprocedure) into definition;
  needle:='if not found or d.status<>''ready_for_collection'' or d.ready_at>now()-interval ''3 days'' then';
  replacement:='if not found or d.status<>''ready_for_collection'' or d.shelf_confirmed_at is null or d.shelf_confirmed_at>now()-interval ''3 days'' or (not public.club_location_authorized(p_organisation_id,d.collection_location_id) and not public.club_has_active_role(p_organisation_id,array[''owner'',''gym_admin''])) then';
  if position(needle in definition)=0 then raise exception 'Shelf reminder age check changed; refusing reminder correction'; end if;
  execute replace(definition,needle,replacement);
end;
$reminder_guard$;

do $collection_guards$
declare definition text; needle text; replacement text;
begin
  select pg_get_functiondef('public.club_list_ready_collections(uuid,uuid)'::regprocedure) into definition;
  needle:='where d.organisation_id=p_organisation_id and d.status=''ready_for_collection'' and (p_location_id is null or d.collection_location_id=p_location_id)';
  replacement:='where d.organisation_id=p_organisation_id and d.status=''ready_for_collection'' and d.shelf_confirmed_at is not null and (p_location_id is null or d.collection_location_id=p_location_id)';
  if position(needle in definition)=0 then raise exception 'Ready collection list changed; refusing shelf-gating correction'; end if;
  execute replace(definition,needle,replacement);
  select pg_get_functiondef('public.club_list_ready_collections(uuid,uuid)'::regprocedure) into definition;
  needle:='where public.club_capability_allowed(p_organisation_id,auth.uid(),''commerce.collections_manage'')'||E'\n'||'  and not exists (select 1 from public.club_supplier_demand pending';
  replacement:='where public.club_capability_allowed(p_organisation_id,auth.uid(),''commerce.collections_manage'')'||E'\n'||'  and (public.club_location_authorized(p_organisation_id,x.collection_location_id) or public.club_has_active_role(p_organisation_id,array[''owner'',''gym_admin'']))'||E'\n'||'  and not exists (select 1 from public.club_supplier_demand pending';
  if position(needle in definition)=0 then raise exception 'Ready collection venue guard changed; refusing venue-scoping correction'; end if;
  execute replace(definition,needle,replacement);
  select pg_get_functiondef('public.club_collect_supplier_demand(uuid,uuid)'::regprocedure) into definition;
  needle:='if d.status<>''ready_for_collection'' or d.quantity_received<d.quantity_required or d.quantity_allocated<d.quantity_required then';
  replacement:='if d.status<>''ready_for_collection'' or d.shelf_confirmed_at is null or d.quantity_received<d.quantity_required or d.quantity_allocated<d.quantity_required then';
  if position(needle in definition)=0 then raise exception 'Demand collection guard changed; refusing shelf-gating correction'; end if;
  execute replace(definition,needle,replacement);
  select pg_get_functiondef('public.club_collect_supplier_demand(uuid,uuid)'::regprocedure) into definition;
  needle:='if not found then raise exception ''Customer allocation was not found'' using errcode=''P0002''; end if;';
  replacement:=needle||' if not public.club_location_authorized(p_organisation_id,d.collection_location_id) and not public.club_has_active_role(p_organisation_id,array[''owner'',''gym_admin'']) then raise exception ''This venue is not authorised'' using errcode=''42501''; end if;';
  if position(needle in definition)=0 then raise exception 'Demand collection venue guard changed; refusing venue-scoping correction'; end if;
  execute replace(definition,needle,replacement);
end;
$collection_guards$;

create or replace function public.club_confirm_collection(p_organisation_id uuid,p_order_id uuid)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_user uuid:=auth.uid(); v_ready integer; v_now timestamptz:=now();
begin
 if v_user is null or not public.club_capability_allowed(p_organisation_id,v_user,'commerce.collections_manage') then raise exception 'Collection access is not permitted' using errcode='42501'; end if;
 perform 1 from public.club_supplier_demand where organisation_id=p_organisation_id and order_id=p_order_id for update;
 if not found then raise exception 'Collection order not found' using errcode='P0002'; end if;
 if exists(select 1 from public.club_supplier_demand d where d.organisation_id=p_organisation_id and d.order_id=p_order_id and not public.club_location_authorized(p_organisation_id,d.collection_location_id) and not public.club_has_active_role(p_organisation_id,array['owner','gym_admin'])) then raise exception 'This venue is not authorised' using errcode='42501'; end if;
 if exists(select 1 from public.club_supplier_demand d where d.organisation_id=p_organisation_id and d.order_id=p_order_id and d.status='ready_for_collection' and d.shelf_confirmed_at is null) then raise exception 'Staff must confirm physical shelf placement first' using errcode='22023'; end if;
 if exists(select 1 from public.club_supplier_demand d where d.organisation_id=p_organisation_id and d.order_id=p_order_id and d.status not in ('ready_for_collection','collected','cancelled')) then raise exception 'Order is not ready for collection' using errcode='22023'; end if;
 select count(*)::integer into v_ready from public.club_supplier_demand d where d.organisation_id=p_organisation_id and d.order_id=p_order_id and d.status='ready_for_collection' and d.shelf_confirmed_at is not null;
 if v_ready=0 then return jsonb_build_object('status','already_collected','order_id',p_order_id); end if;
 update public.club_supplier_demand set status='collected',collected_at=coalesce(collected_at,v_now),collected_by=coalesce(collected_by,v_user),updated_at=v_now where organisation_id=p_organisation_id and order_id=p_order_id and status='ready_for_collection' and shelf_confirmed_at is not null;
 return jsonb_build_object('status','collected','order_id',p_order_id,'collected_at',v_now,'collected_by',v_user);
end; $$;
revoke all on function public.club_confirm_collection(uuid,uuid) from public,anon;
grant execute on function public.club_confirm_collection(uuid,uuid) to authenticated;

create or replace function public.club_confirm_supplier_shelf_ready(p_organisation_id uuid,p_demand_id uuid)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare d public.club_supplier_demand%rowtype; received integer; allocated integer; changed boolean;
begin
  if auth.uid() is null or not public.club_capability_allowed(p_organisation_id,auth.uid(),'supplier.receive') then
    raise exception 'Shelf confirmation is not permitted' using errcode='42501';
  end if;
  select * into d from public.club_supplier_demand
    where id=p_demand_id and organisation_id=p_organisation_id for update;
  if not found then raise exception 'Customer allocation not found' using errcode='P0002'; end if;
  if not public.club_location_authorized(p_organisation_id,d.collection_location_id)
     and not public.club_has_active_role(p_organisation_id,array['owner','gym_admin']) then
    raise exception 'This venue is not authorised' using errcode='42501';
  end if;
  if d.status='cancelled' then raise exception 'Cancelled allocation cannot be placed on the shelf' using errcode='22023'; end if;
  select coalesce(sum(r.quantity_received),0)::integer into received
  from public.club_supplier_receipt_lines r
  join public.club_supplier_order_batch_lines bl on bl.id=r.batch_line_id
  where bl.batch_id=d.batch_id and bl.supplier_product_id=d.supplier_product_id;
  select coalesce(sum(a.quantity_allocated),0)::integer into allocated
  from public.club_supplier_allocations a where a.organisation_id=p_organisation_id and a.demand_id=d.id;
  if d.batch_id is null or received<d.quantity_required or allocated<d.quantity_required then
    raise exception 'The full supplier receipt and customer allocation are not recorded yet' using errcode='22023';
  end if;
  changed:=d.status is distinct from 'ready_for_collection' or d.shelf_confirmed_at is null;
  update public.club_supplier_demand set status='ready_for_collection',
    quantity_received=greatest(quantity_received,received),quantity_allocated=greatest(quantity_allocated,allocated),
    received_at=coalesce(received_at,now()),ready_at=coalesce(ready_at,now()),
    shelf_confirmed_at=coalesce(shelf_confirmed_at,now()),shelf_confirmed_by=coalesce(shelf_confirmed_by,auth.uid()),updated_at=now()
  where id=d.id and organisation_id=p_organisation_id returning * into d;
  if changed then
    insert into public.club_notification_events(organisation_id,user_id,event_type,order_id,payload)
    values(p_organisation_id,d.user_id,'order_ready_for_collection',d.order_id,
      jsonb_build_object('state','queued','collection_code',d.collection_code))
    on conflict(order_id,event_type) do nothing;
  end if;
  return to_jsonb(d);
end; $$;

create or replace function public.club_confirm_collection_by_code(p_organisation_id uuid,p_collection_code text,p_location_id uuid)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare d public.club_supplier_demand%rowtype;
begin
  if auth.uid() is null or not public.club_capability_allowed(p_organisation_id,auth.uid(),'commerce.collections_manage') then
    raise exception 'Collection access is not permitted' using errcode='42501';
  end if;
  if nullif(btrim(p_collection_code),'') is null or p_location_id is null
     or (not public.club_location_authorized(p_organisation_id,p_location_id)
       and not public.club_has_active_role(p_organisation_id,array['owner','gym_admin'])) then
    raise exception 'Collection code or venue is invalid' using errcode='42501';
  end if;
  select * into d from public.club_supplier_demand
  where organisation_id=p_organisation_id and collection_location_id=p_location_id
    and upper(btrim(collection_code))=upper(btrim(p_collection_code)) for update;
  if not found then raise exception 'Collection code was not found at this venue' using errcode='P0002'; end if;
  if d.status='collected' then return jsonb_build_object('status','already_collected','demand_id',d.id); end if;
  if d.status<>'ready_for_collection' or d.shelf_confirmed_at is null then
    raise exception 'Staff must confirm physical shelf placement before collection' using errcode='22023';
  end if;
  update public.club_supplier_demand set status='collected',collected_at=coalesce(collected_at,now()),
    collected_by=coalesce(collected_by,auth.uid()),updated_at=now()
  where id=d.id and organisation_id=p_organisation_id returning * into d;
  return jsonb_build_object('status','collected','demand_id',d.id,'order_id',d.order_id,'collected_at',d.collected_at);
end; $$;

revoke all on function public.club_confirm_supplier_shelf_ready(uuid,uuid),public.club_confirm_collection_by_code(uuid,text,uuid) from public,anon;
grant execute on function public.club_confirm_supplier_shelf_ready(uuid,uuid),public.club_confirm_collection_by_code(uuid,text,uuid) to authenticated;
commit;
