-- Operational customer-order read model. Payment processing remains unchanged.
create or replace function public.club_management_list_orders_secure(
  p_organisation_id uuid,p_search text default null,p_status text default null,p_location_id uuid default null,p_limit integer default 100
) returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public as $$
declare v_rows jsonb;
begin
  if auth.uid() is null or not public.club_capability_allowed(p_organisation_id,auth.uid(),'finance.manage') then
    raise exception 'Order management access is not permitted' using errcode='42501';
  end if;
  if p_status is not null and p_status not in ('draft','pending_payment','partially_paid','paid','fulfilled','cancelled','refunded') then raise exception 'Order status filter is invalid' using errcode='22023'; end if;
  if p_location_id is not null and (not exists(select 1 from public.club_locations l where l.id=p_location_id and l.organisation_id=p_organisation_id) or not public.club_location_authorized(p_organisation_id,p_location_id)) then raise exception 'Order location is outside authorised scope' using errcode='42501'; end if;
  select coalesce(jsonb_agg(q.item order by q.created_at desc),'[]'::jsonb) into v_rows from (
    select o.created_at,jsonb_build_object(
      'id',o.id,'reference',coalesce(apparel.order_number,left(upper(replace(o.id::text,'-','')),10)),'organisation_id',o.organisation_id,'location_id',o.location_id,
      'location_name',l.name,'customer_id',o.customer_id,'customer_name',coalesce(nullif(btrim(concat_ws(' ',apparel.customer_first_name,apparel.customer_surname)),''),nullif(btrim(c.display_name),''),nullif(btrim(profile.display_name),'')),
      'customer_email',coalesce(nullif(btrim(apparel.customer_email),''),nullif(btrim(c.email),''),nullif(btrim(profile.email),'')),'customer_phone',coalesce(nullif(btrim(apparel.customer_phone),''),c.phone),
      'customer_type',case when o.user_id is not null then 'member' else 'guest' end,
      'status',o.status,'financial_status',case when o.status in ('cancelled','refunded','fulfilled') then o.status when o.total_minor>0 and coalesce(p.confirmed_minor,0)>=o.total_minor then 'paid' when coalesce(p.confirmed_minor,0)>0 then 'partially_paid' else o.status end,
      'currency',o.currency,'subtotal_minor',o.subtotal_minor,'discount_minor',o.discount_minor,'total_minor',o.total_minor,
      'confirmed_minor',coalesce(p.confirmed_minor,0),'reserved_minor',coalesce(p.reserved_minor,0),
      'outstanding_minor',greatest(0,o.total_minor-coalesce(p.confirmed_minor,0)),
      'created_at',o.created_at,'items',coalesce((select jsonb_agg(jsonb_build_object(
        'product_id',i.product_id,'name',i.product_name,'quantity',i.quantity,'unit_price_minor',i.unit_price_minor,'line_total_minor',i.line_total_minor,'stock_tracked',i.stock_tracked,
        'variant',coalesce(nullif(i.variant_colour,''),offer.variant),'size',coalesce(nullif(i.variant_size,''),offer.size),'supplier_product_name',offer.name,
        'supplier_status',case when o.status in ('cancelled','refunded') then 'cancelled' else d.status end,'supplier_quantity',d.quantity_required,'supplier_received',d.quantity_received,'supplier_allocated',d.quantity_allocated,'supplier_batch_reference',batch.reference,'supplier_batch_status',batch.status,
        'stock_reservation_status',(select sr.status from public.club_stock_reservations sr where sr.organisation_id=i.organisation_id and sr.order_id=o.id and sr.order_item_id=i.id order by sr.created_at desc limit 1),
        'stock_available',case when i.stock_tracked and d.id is null then greatest(0,coalesce((select sum(sm.quantity_delta) from public.club_stock_movements sm where sm.organisation_id=i.organisation_id and sm.location_id=o.location_id and sm.product_id=i.product_id),0)-coalesce((select sum(sr.quantity) from public.club_stock_reservations sr where sr.organisation_id=i.organisation_id and sr.location_id=o.location_id and sr.product_id=i.product_id and sr.status='active'),0)) else null end
      ) order by i.created_at) from public.club_order_items i
        left join lateral (select sp.variant,sp.size,sp.name from public.club_supplier_products sp where sp.organisation_id=i.organisation_id and sp.club_product_id=i.product_id and sp.sellable and not sp.discontinued order by sp.created_at limit 1) offer on true
        left join public.club_supplier_demand d on d.order_item_id=i.id and d.organisation_id=i.organisation_id
        left join public.club_supplier_order_batches batch on batch.id=d.batch_id and batch.organisation_id=d.organisation_id
        where i.order_id=o.id and i.organisation_id=p_organisation_id),'[]'::jsonb),
      'payments',coalesce((select jsonb_agg(jsonb_build_object('id',x.id,'amount_minor',x.amount_minor,'processor_fee_minor',x.processor_fee_minor,'settlement_amount_minor',x.settlement_amount_minor,'payment_account_id',x.payment_account_id,'currency',x.currency,'method',x.method,'external_method',x.external_method,'external_reference',x.external_reference,'receiving_account_label',x.receiving_account_label,'received_at',x.received_at,'status',x.status,'verification_status',x.verification_status,'recorded_by',x.recorded_by,'verified_by',x.verified_by,'verified_at',x.verified_at,'merchant_entity',x.merchant_entity) order by x.created_at) from public.club_payments x where x.order_id=o.id and x.organisation_id=o.organisation_id),'[]'::jsonb)
    ) as item
    from public.club_orders o
    left join public.club_customers c on c.id=o.customer_id and c.organisation_id=o.organisation_id
    left join public.club_madhouse_apparel_order_details apparel on apparel.order_id=o.id and apparel.organisation_id=o.organisation_id
    left join public.profiles profile on profile.id=o.user_id
    left join public.club_locations l on l.id=o.location_id and l.organisation_id=o.organisation_id
    left join lateral (select sum(x.amount_minor) filter(where x.status='paid')::integer as confirmed_minor,sum(x.amount_minor) filter(where x.status='pending')::integer as reserved_minor from public.club_payments x where x.order_id=o.id and x.organisation_id=o.organisation_id) p on true
    where o.organisation_id=p_organisation_id and (p_location_id is null or o.location_id=p_location_id)
      and (public.club_location_authorized(p_organisation_id,o.location_id) or public.club_has_active_role(p_organisation_id,array['owner','gym_admin']))
      and (p_status is null or o.status=p_status or (p_status='partially_paid' and p.confirmed_minor>0 and p.confirmed_minor<o.total_minor))
      and (nullif(btrim(p_search),'') is null or o.id::text ilike '%'||btrim(p_search)||'%' or coalesce(apparel.customer_first_name||' '||apparel.customer_surname,c.display_name,profile.display_name,'') ilike '%'||btrim(p_search)||'%' or coalesce(apparel.customer_email,c.email,profile.email,'') ilike '%'||btrim(p_search)||'%' or exists(select 1 from public.club_order_items si where si.order_id=o.id and (si.product_name ilike '%'||btrim(p_search)||'%' or coalesce(si.variant_colour,'') ilike '%'||btrim(p_search)||'%' or coalesce(si.variant_size,'') ilike '%'||btrim(p_search)||'%')))
    order by o.created_at desc limit greatest(1,least(coalesce(p_limit,100),250))
  ) q;
  return v_rows;
end $$;
revoke all on function public.club_management_list_orders_secure(uuid,text,text,uuid,integer) from public,anon,authenticated;
grant execute on function public.club_management_list_orders_secure(uuid,text,text,uuid,integer) to authenticated;

create or replace function public.club_list_supplier_demand(p_organisation_id uuid) returns jsonb language sql security definer set search_path=pg_catalog,public as $$
select coalesce(jsonb_agg(jsonb_build_object(
  'id',d.id,'supplier_id',d.supplier_id,'supplier',s.name,'supplier_product_id',sp.id,'supplier_sku',sp.supplier_sku,'barcode',sp.barcode,
  'product',coalesce(cp.name,sp.name),'brand',coalesce(cp.brand,sp.brand),'variant',sp.variant,'size',sp.size,
  'quantity_required',d.quantity_required,'quantity_received',d.quantity_received,'quantity_allocated',d.quantity_allocated,'status',case when o.status in ('cancelled','refunded') then 'cancelled' else d.status end,
  'order_id',d.order_id,'order_reference',left(upper(replace(d.order_id::text,'-','')),10),'order_item_id',d.order_item_id,
  'customer_name',coalesce(nullif(btrim(c.display_name),''),nullif(btrim(profile.display_name),'')),
  'customer_email',coalesce(nullif(btrim(c.email),''),nullif(btrim(profile.email),'')),'customer_phone',c.phone,
  'collection_location',l.name,'batch_id',d.batch_id,'batch_reference',b.reference,'batch_status',b.status,'ordered_at',d.ordered_at
) order by s.name,coalesce(cp.name,sp.name),sp.variant,sp.size,d.created_at),'[]'::jsonb)
from public.club_supplier_demand d
join public.club_suppliers s on s.id=d.supplier_id and s.organisation_id=d.organisation_id
join public.club_supplier_products sp on sp.id=d.supplier_product_id and sp.organisation_id=d.organisation_id
left join public.club_commerce_products cp on cp.id=sp.club_product_id and cp.organisation_id=d.organisation_id
left join public.club_orders o on o.id=d.order_id and o.organisation_id=d.organisation_id
left join public.club_customers c on c.id=o.customer_id and c.organisation_id=o.organisation_id
left join public.profiles profile on profile.id=o.user_id
left join public.club_locations l on l.id=d.collection_location_id and l.organisation_id=d.organisation_id
left join public.club_supplier_order_batches b on b.id=d.batch_id and b.organisation_id=d.organisation_id
where d.organisation_id=p_organisation_id and (public.club_location_authorized(p_organisation_id,d.collection_location_id) or public.club_has_active_role(p_organisation_id,array['owner','gym_admin'])) and public.club_capability_allowed(p_organisation_id,auth.uid(),'supplier.orders_manage');
$$;
revoke all on function public.club_list_supplier_demand(uuid) from public,anon;
grant execute on function public.club_list_supplier_demand(uuid) to authenticated;

-- Safe unscheduled fallback when a supplier has no configured order cycle.
-- Demand remains supplier-specific and is locked before it is assigned once.
create or replace function public.club_create_supplier_order_batch(p_organisation_id uuid,p_supplier_id uuid) returns jsonb
language plpgsql security definer set search_path=pg_catalog,public as $$
declare b public.club_supplier_order_batches%rowtype; line record; sequence_value integer; reference_value text;
begin
  if auth.uid() is null or not public.club_capability_allowed(p_organisation_id,auth.uid(),'supplier.orders_manage') then raise exception 'Supplier ordering is not permitted' using errcode='42501'; end if;
  if not exists(select 1 from public.club_suppliers s where s.id=p_supplier_id and s.organisation_id=p_organisation_id and s.active) then raise exception 'Supplier is unavailable' using errcode='P0002'; end if;
  perform 1 from public.club_supplier_demand d join public.club_orders o on o.id=d.order_id and o.organisation_id=d.organisation_id
    where d.organisation_id=p_organisation_id and d.supplier_id=p_supplier_id and d.status='outstanding' and d.batch_id is null and o.status in ('paid','fulfilled') for update of d;
  if not found then raise exception 'No outstanding paid customer demand' using errcode='P0002'; end if;
  insert into public.club_supplier_order_counters(organisation_id,next_value) values(p_organisation_id,2)
    on conflict(organisation_id) do update set next_value=club_supplier_order_counters.next_value+1 returning next_value-1 into sequence_value;
  reference_value:='SUP-'||to_char(now(),'YYYYMMDD')||'-'||lpad(sequence_value::text,4,'0');
  insert into public.club_supplier_order_batches(organisation_id,supplier_id,reference,created_by)
    values(p_organisation_id,p_supplier_id,reference_value,auth.uid()) returning * into b;
  for line in select d.supplier_product_id,sum(d.quantity_required)::integer as quantity
    from public.club_supplier_demand d join public.club_orders o on o.id=d.order_id and o.organisation_id=d.organisation_id
    where d.organisation_id=p_organisation_id and d.supplier_id=p_supplier_id and d.status='outstanding' and d.batch_id is null and o.status in ('paid','fulfilled')
    group by d.supplier_product_id loop
    insert into public.club_supplier_order_batch_lines(batch_id,supplier_product_id,quantity_ordered,member_quantity,replenishment_quantity)
      values(b.id,line.supplier_product_id,line.quantity,line.quantity,0);
    update public.club_supplier_demand d set batch_id=b.id,updated_at=now()
      from public.club_orders o where o.id=d.order_id and o.organisation_id=d.organisation_id and d.organisation_id=p_organisation_id and d.supplier_id=p_supplier_id and d.supplier_product_id=line.supplier_product_id and d.status='outstanding' and d.batch_id is null and o.status in ('paid','fulfilled');
  end loop;
  return to_jsonb(b);
end $$;
revoke all on function public.club_create_supplier_order_batch(uuid,uuid) from public,anon;
grant execute on function public.club_create_supplier_order_batch(uuid,uuid) to authenticated;

-- Keep purchase history, but remove cancelled/refunded customer allocations from
-- active purchasing and collection queues. Batch lines remain as audit history.
create or replace function public.club_cancel_supplier_demand_for_order_status() returns trigger
language plpgsql security definer set search_path=pg_catalog,public as $$
begin
  if new.status in ('cancelled','refunded') and old.status is distinct from new.status then
    update public.club_supplier_demand set status='cancelled',updated_at=now()
    where organisation_id=new.organisation_id and order_id=new.id and status not in ('cancelled','collected');
  end if;
  return new;
end $$;
revoke all on function public.club_cancel_supplier_demand_for_order_status() from public,anon,authenticated;
drop trigger if exists club_cancel_supplier_demand_on_order_status on public.club_orders;
create trigger club_cancel_supplier_demand_on_order_status after update of status on public.club_orders
for each row execute function public.club_cancel_supplier_demand_for_order_status();

create or replace function public.club_list_collection_shelf_queue(p_organisation_id uuid,p_location_id uuid default null)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare result jsonb;
begin
  if auth.uid() is null or not public.club_capability_allowed(p_organisation_id,auth.uid(),'supplier.receive') then raise exception 'Shelf queue is not permitted' using errcode='42501'; end if;
  select coalesce(jsonb_agg(jsonb_build_object('id',x.id,'collection_code',x.collection_code,'order_id',x.order_id,
    'user_id',x.user_id,'location_id',x.location_id,'order_reference',left(upper(replace(x.order_id::text,'-','')),10),
    'member_name',coalesce(nullif(btrim(c.display_name),''),nullif(btrim(profile.display_name),'')),
    'customer_email',coalesce(nullif(btrim(c.email),''),nullif(btrim(profile.email),'')),'customer_phone',c.phone,
    'collection_location',l.name,'items_summary',x.items_summary,'ready_at',x.ready_at,
    'shelf_confirmed_at',x.shelf_confirmed_at,'status',x.status) order by x.ready_at),'[]'::jsonb) into result
  from (select d.id,d.collection_code,d.order_id,d.user_id,d.collection_location_id as location_id,d.ready_at,d.shelf_confirmed_at,d.status,
      string_agg(concat_ws(' · ',nullif(coalesce(cp.name,sp.name),''),nullif(sp.variant,''),nullif(sp.size,''))||' × '||d.quantity_required::text,', ' order by sp.name,sp.variant,sp.size) as items_summary
    from public.club_supplier_demand d join public.club_supplier_products sp on sp.id=d.supplier_product_id and sp.organisation_id=d.organisation_id
    left join public.club_commerce_products cp on cp.id=sp.club_product_id and cp.organisation_id=d.organisation_id
    where d.organisation_id=p_organisation_id and d.status in ('received','ready_for_collection') and d.quantity_received>=d.quantity_required and d.quantity_allocated>=d.quantity_required and (p_location_id is null or d.collection_location_id=p_location_id) and (public.club_location_authorized(p_organisation_id,d.collection_location_id) or public.club_has_active_role(p_organisation_id,array['owner','gym_admin']))
    group by d.id,d.collection_code,d.order_id,d.user_id,d.collection_location_id,d.ready_at,d.shelf_confirmed_at,d.status) x
  left join public.club_customers c on c.organisation_id=p_organisation_id and c.user_id=x.user_id
  left join public.profiles profile on profile.id=x.user_id
  left join public.club_locations l on l.id=x.location_id and l.organisation_id=p_organisation_id;
  return result;
end $$;
revoke all on function public.club_list_collection_shelf_queue(uuid,uuid) from public,anon;
grant execute on function public.club_list_collection_shelf_queue(uuid,uuid) to authenticated;

create or replace function public.club_list_supplier_batch_receipts(p_organisation_id uuid,p_batch_id uuid) returns jsonb
language sql stable security definer set search_path=pg_catalog,public as $$
select coalesce(jsonb_agg(jsonb_build_object(
  'receipt_line_id',rl.id,'batch_line_id',bl.id,'supplier_product_id',bl.supplier_product_id,
  'product',sp.name,'variant',sp.variant,'size',sp.size,'quantity_received',rl.member_quantity_received,
  'quantity_allocated',coalesce((select sum(a.quantity_allocated) from public.club_supplier_allocations a where a.receipt_line_id=rl.id),0),
  'demands',coalesce((select jsonb_agg(jsonb_build_object('id',d.id,'order_reference',left(upper(replace(d.order_id::text,'-','')),10),
    'customer_name',coalesce(nullif(btrim(c.display_name),''),nullif(btrim(profile.display_name),'')),
    'customer_email',coalesce(nullif(btrim(c.email),''),nullif(btrim(profile.email),'')),
    'location',l.name,'quantity_required',d.quantity_required,'quantity_allocated',d.quantity_allocated,
    'quantity_remaining',greatest(0,d.quantity_required-d.quantity_allocated)) order by d.created_at)
    from public.club_supplier_demand d left join public.club_orders o on o.id=d.order_id and o.organisation_id=d.organisation_id
    left join public.club_customers c on c.id=o.customer_id and c.organisation_id=o.organisation_id
    left join public.profiles profile on profile.id=o.user_id
    left join public.club_locations l on l.id=d.collection_location_id and l.organisation_id=d.organisation_id
    where d.batch_id=p_batch_id and d.organisation_id=p_organisation_id and d.supplier_product_id=bl.supplier_product_id and d.status not in ('cancelled','collected') and o.status in ('paid','fulfilled')
      and (public.club_location_authorized(p_organisation_id,d.collection_location_id) or public.club_has_active_role(p_organisation_id,array['owner','gym_admin']))),'[]'::jsonb)
) order by rl.created_at),'[]'::jsonb)
from public.club_supplier_receipt_lines rl join public.club_supplier_receipts r on r.id=rl.receipt_id and r.organisation_id=p_organisation_id and r.batch_id=p_batch_id
join public.club_supplier_order_batch_lines bl on bl.id=rl.batch_line_id and bl.batch_id=p_batch_id
join public.club_supplier_products sp on sp.id=bl.supplier_product_id and sp.organisation_id=p_organisation_id
where public.club_capability_allowed(p_organisation_id,auth.uid(),'supplier.receive')
  and exists(select 1 from public.club_supplier_order_batches b where b.id=p_batch_id and b.organisation_id=p_organisation_id);
$$;
revoke all on function public.club_list_supplier_batch_receipts(uuid,uuid) from public,anon;
grant execute on function public.club_list_supplier_batch_receipts(uuid,uuid) to authenticated;

-- Staff may close ready lines individually, which preserves partial order fulfilment.
create or replace function public.club_collect_supplier_demand(p_organisation_id uuid,p_demand_id uuid) returns jsonb
language plpgsql security definer set search_path=pg_catalog,public as $$
declare d public.club_supplier_demand%rowtype;
begin
  if auth.uid() is null or not public.club_capability_allowed(p_organisation_id,auth.uid(),'commerce.collections_manage') then raise exception 'Collection access is not permitted' using errcode='42501'; end if;
  select * into d from public.club_supplier_demand where id=p_demand_id and organisation_id=p_organisation_id for update;
  if not found then raise exception 'Customer allocation was not found' using errcode='P0002'; end if;
  if d.status='collected' then return to_jsonb(d); end if;
  if d.status<>'ready_for_collection' or d.quantity_received<d.quantity_required or d.quantity_allocated<d.quantity_required then raise exception 'Customer allocation is not ready' using errcode='22023'; end if;
  update public.club_supplier_demand set status='collected',collected_at=coalesce(collected_at,now()),collected_by=coalesce(collected_by,auth.uid()),updated_at=now() where id=d.id returning * into d;
  return to_jsonb(d);
end $$;
revoke all on function public.club_collect_supplier_demand(uuid,uuid) from public,anon;
grant execute on function public.club_collect_supplier_demand(uuid,uuid) to authenticated;
