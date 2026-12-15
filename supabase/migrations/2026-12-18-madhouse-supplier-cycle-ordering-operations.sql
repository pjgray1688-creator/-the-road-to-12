-- Clear supplier-cycle purchase lists, identifiable unit costs, and safe
-- idempotent addition of newly eligible demand to an existing draft cycle.
begin;

alter table public.club_supplier_order_batches
  add column if not exists supplier_order_reference text;

create or replace function public.club_list_supplier_demand(p_organisation_id uuid)
returns jsonb language sql security definer set search_path=pg_catalog,public as $$
select coalesce(jsonb_agg(jsonb_build_object(
  'id',d.id,'supplier_id',d.supplier_id,'supplier',s.name,
  'supplier_product_id',sp.id,'supplier_sku',sp.supplier_sku,'barcode',sp.barcode,
  'product',coalesce(cp.name,sp.name),'brand',coalesce(cp.brand,sp.brand),
  'variant',sp.variant,'size',sp.size,'pack_quantity',sp.pack_quantity,'order_unit',sp.member_orderable_unit,
  'supplier_cost_ex_vat_minor',coalesce(sp.trade_cost_ex_vat_minor,sp.wholesale_cost_minor),
  'supplier_cost_source',case when sp.trade_cost_ex_vat_minor is not null then 'Active Sports trade cost' when sp.wholesale_cost_minor is not null then 'legacy wholesale cost' end,
  'supplied_vat_rate',sp.supplied_vat_rate,
  'availability_status',sp.availability_status,'availability_checked_at',sp.availability_checked_at,
  'discontinued',sp.discontinued,'fulfilment_type',sp.fulfilment_type,
  'quantity_required',d.quantity_required,'quantity_received',d.quantity_received,'quantity_allocated',d.quantity_allocated,
  'status',case when o.status in ('cancelled','refunded') then 'cancelled' else d.status end,
  'order_id',d.order_id,'order_reference',left(upper(replace(d.order_id::text,'-','')),10),'order_item_id',d.order_item_id,
  'customer_name',coalesce(nullif(btrim(c.display_name),''),nullif(btrim(profile.display_name),'')),
  'customer_email',coalesce(nullif(btrim(c.email),''),nullif(btrim(profile.email),'')),
  'collection_location',l.name,'batch_id',d.batch_id,'cycle_id',d.cycle_id,
  'batch_reference',b.reference,'batch_status',b.status,'ordered_at',d.ordered_at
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
where d.organisation_id=p_organisation_id
  and (public.club_location_authorized(p_organisation_id,d.collection_location_id) or public.club_has_active_role(p_organisation_id,array['owner','gym_admin']))
  and public.club_capability_allowed(p_organisation_id,auth.uid(),'supplier.orders_manage');
$$;
revoke all on function public.club_list_supplier_demand(uuid) from public,anon;
grant execute on function public.club_list_supplier_demand(uuid) to authenticated;

create or replace function public.club_list_supplier_order_batches(p_organisation_id uuid)
returns jsonb language sql security definer set search_path=pg_catalog,public as $$
select coalesce(jsonb_agg(jsonb_build_object(
  'id',b.id,'supplier_id',b.supplier_id,'reference',b.reference,'supplier',s.name,
  'status',b.status,'created_at',b.created_at,'ordered_at',b.ordered_at,'supplier_order_reference',b.supplier_order_reference,
  'cycle_key',c.cycle_key,'cycle_status',c.status,'cutoff_at',c.cutoff_at,
  'order_date',c.order_date,'delivery_start_date',c.delivery_start_date,'delivery_end_date',c.delivery_end_date,
  'lines',(select count(*) from public.club_supplier_order_batch_lines x where x.batch_id=b.id),
  'units',(select coalesce(sum(x.quantity_ordered),0) from public.club_supplier_order_batch_lines x where x.batch_id=b.id),
  'member_units',(select coalesce(sum(x.member_quantity),0) from public.club_supplier_order_batch_lines x where x.batch_id=b.id),
  'replenishment_units',(select coalesce(sum(x.replenishment_quantity),0) from public.club_supplier_order_batch_lines x where x.batch_id=b.id)
) order by b.created_at desc),'[]'::jsonb)
from public.club_supplier_order_batches b
join public.club_suppliers s on s.id=b.supplier_id
left join public.club_supplier_order_cycles c on c.id=b.cycle_id
where b.organisation_id=p_organisation_id
  and public.club_capability_allowed(p_organisation_id,auth.uid(),'supplier.orders_manage');
$$;
revoke all on function public.club_list_supplier_order_batches(uuid) from public,anon;
grant execute on function public.club_list_supplier_order_batches(uuid) to authenticated;

create or replace function public.club_get_supplier_order_batch(p_organisation_id uuid,p_batch_id uuid)
returns jsonb language sql security definer set search_path=pg_catalog,public as $$
select jsonb_build_object(
  'batch',to_jsonb(b),'supplier',s.name,
  'lines',coalesce((select jsonb_agg(jsonb_build_object(
    'id',bl.id,'supplier_product_id',sp.id,'supplier_sku',sp.supplier_sku,'barcode',sp.barcode,
    'brand',sp.brand,'product',sp.name,'variant',sp.variant,'size',sp.size,'pack_quantity',sp.pack_quantity,'order_unit',sp.member_orderable_unit,
    'quantity',bl.quantity_ordered,'member_quantity',bl.member_quantity,'replenishment_quantity',bl.replenishment_quantity,
    'supplier_cost_ex_vat_minor',coalesce(sp.trade_cost_ex_vat_minor,sp.wholesale_cost_minor),
    'supplier_cost_source',case when sp.trade_cost_ex_vat_minor is not null then 'Active Sports trade cost' when sp.wholesale_cost_minor is not null then 'legacy wholesale cost' end,
    'supplied_vat_rate',sp.supplied_vat_rate,
    'estimated_cost_ex_vat_minor',case when coalesce(sp.trade_cost_ex_vat_minor,sp.wholesale_cost_minor) is null then null else coalesce(sp.trade_cost_ex_vat_minor,sp.wholesale_cost_minor)*bl.quantity_ordered end,
    'estimated_cost_inc_vat_minor',case when coalesce(sp.trade_cost_ex_vat_minor,sp.wholesale_cost_minor) is null or sp.supplied_vat_rate is null then null else round(coalesce(sp.trade_cost_ex_vat_minor,sp.wholesale_cost_minor)*bl.quantity_ordered*(1+sp.supplied_vat_rate))::integer end,
    'received',(select coalesce(sum(quantity_received),0) from public.club_supplier_receipt_lines where batch_line_id=bl.id)
  ) order by sp.brand,sp.name,sp.variant,sp.size),'[]'::jsonb)
  from public.club_supplier_order_batch_lines bl
  join public.club_supplier_products sp on sp.id=bl.supplier_product_id
  where bl.batch_id=b.id)
)
from public.club_supplier_order_batches b
join public.club_suppliers s on s.id=b.supplier_id
where b.id=p_batch_id and b.organisation_id=p_organisation_id
  and public.club_capability_allowed(p_organisation_id,auth.uid(),'supplier.orders_manage');
$$;
revoke all on function public.club_get_supplier_order_batch(uuid,uuid) from public,anon;
grant execute on function public.club_get_supplier_order_batch(uuid,uuid) to authenticated;

create or replace function public.club_mark_supplier_ordered_with_reference(p_organisation_id uuid,p_batch_id uuid,p_supplier_order_reference text)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare b public.club_supplier_order_batches%rowtype; c public.club_supplier_order_cycles%rowtype; reference_value text;
begin
  if not public.club_capability_allowed(p_organisation_id,auth.uid(),'supplier.orders_manage') then
    raise exception 'Supplier ordering is not permitted' using errcode='42501';
  end if;
  reference_value:=nullif(btrim(p_supplier_order_reference),'');
  if reference_value is null or length(reference_value)>120 or reference_value~E'[\\r\\n\\t]' then
    raise exception 'Enter the supplier confirmation reference before marking this order placed' using errcode='22023';
  end if;
  select * into b from public.club_supplier_order_batches where id=p_batch_id and organisation_id=p_organisation_id for update;
  if not found then raise exception 'Supplier order not found' using errcode='P0002'; end if;
  if b.status='ordered' then
    if b.supplier_order_reference is distinct from reference_value then raise exception 'Supplier order is already recorded with a different reference' using errcode='22023'; end if;
    return to_jsonb(b);
  end if;
  update public.club_supplier_order_batches
    set status='ordered',ordered_by=auth.uid(),ordered_at=coalesce(ordered_at,now()),supplier_order_reference=reference_value,updated_at=now()
    where id=b.id returning * into b;
  update public.club_supplier_demand set status='ordered',ordered_at=b.ordered_at,updated_at=now()
    where batch_id=b.id and status='outstanding';
  if b.cycle_id is not null then
    update public.club_supplier_order_cycles set status='ordered',updated_at=now() where id=b.cycle_id returning * into c;
  end if;
  return to_jsonb(b);
end;
$$;
revoke all on function public.club_mark_supplier_ordered_with_reference(uuid,uuid,text) from public,anon;
grant execute on function public.club_mark_supplier_ordered_with_reference(uuid,uuid,text) to authenticated;
revoke all on function public.club_mark_supplier_ordered(uuid,uuid) from public,anon,authenticated;

-- Re-running preparation on the same draft weekly batch appends only demand
-- that has not yet been batched. Repeating a run cannot double-add prior lines.
create or replace function public.club_prepare_supplier_cycle(p_organisation_id uuid,p_supplier_id uuid,p_at timestamptz default now())
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare
  s public.club_suppliers%rowtype; c public.club_supplier_order_cycles%rowtype; b public.club_supplier_order_batches%rowtype;
  d record; r record; line_id uuid; local_date date; local_time time; weekday integer; days_to_order integer;
  after_cutoff boolean; cycle_date date; needed integer; free_stock integer; inbound integer; n integer;
  added_lines integer:=0; pending_lines integer:=0;
begin
  if auth.uid() is null or not public.club_capability_allowed(p_organisation_id,auth.uid(),'supplier.orders_manage') then
    raise exception 'Supplier ordering is not permitted' using errcode='42501';
  end if;
  select * into s from public.club_suppliers where id=p_supplier_id and organisation_id=p_organisation_id and active for update;
  if not found or not s.ordering_active then raise exception 'Supplier ordering is not configured' using errcode='P0002'; end if;
  if s.cutoff_weekday is null or s.cutoff_local_time is null or s.order_weekday is null then
    raise exception 'Supplier schedule is incomplete' using errcode='22023';
  end if;
  local_date:=(p_at at time zone s.timezone)::date;
  local_time:=(p_at at time zone s.timezone)::time;
  weekday:=extract(isodow from local_date)::integer%7;
  after_cutoff:=weekday>s.cutoff_weekday or (weekday=s.cutoff_weekday and local_time>=s.cutoff_local_time);
  days_to_order:=(s.order_weekday-weekday+7)%7;
  if after_cutoff then days_to_order:=days_to_order+7; end if;
  cycle_date:=local_date+days_to_order;
  insert into public.club_supplier_order_cycles(organisation_id,supplier_id,cycle_key,cutoff_at,order_date,delivery_start_date,delivery_end_date,status)
  values(p_organisation_id,p_supplier_id,cycle_date::text,
    (((cycle_date-((s.order_weekday-s.cutoff_weekday+7)%7))::date+s.cutoff_local_time) at time zone s.timezone),
    cycle_date,
    case when s.delivery_start_weekday is null then null else cycle_date+(s.delivery_start_weekday-s.order_weekday+7)%7 end,
    case when s.delivery_end_weekday is null then null else cycle_date+(s.delivery_end_weekday-s.order_weekday+7)%7 end,'open')
  on conflict(organisation_id,supplier_id,cycle_key) do update set updated_at=now() returning * into c;

  select * into b from public.club_supplier_order_batches where organisation_id=p_organisation_id and supplier_id=p_supplier_id and cycle_id=c.id for update;
  if found then
    select count(*) into pending_lines from public.club_supplier_demand d
      join public.club_orders o on o.id=d.order_id and o.organisation_id=d.organisation_id
      where d.organisation_id=p_organisation_id and d.supplier_id=p_supplier_id and d.status='outstanding'
        and d.batch_id is null and o.status in ('paid','fulfilled');
    if b.status='draft' and c.status in ('open','prepared') then
      for d in select x.supplier_product_id,sum(x.quantity_required)::integer quantity
        from public.club_supplier_demand x join public.club_orders o on o.id=x.order_id and o.organisation_id=x.organisation_id
        where x.organisation_id=p_organisation_id and x.supplier_id=p_supplier_id and x.status='outstanding'
          and x.batch_id is null and o.status in ('paid','fulfilled') group by x.supplier_product_id
      loop
        insert into public.club_supplier_order_batch_lines(batch_id,supplier_product_id,quantity_ordered,member_quantity,replenishment_quantity)
        values(b.id,d.supplier_product_id,d.quantity,d.quantity,0)
        on conflict(batch_id,supplier_product_id) do update set
          quantity_ordered=club_supplier_order_batch_lines.quantity_ordered+excluded.quantity_ordered,
          member_quantity=club_supplier_order_batch_lines.member_quantity+excluded.member_quantity;
        update public.club_supplier_demand x set batch_id=b.id,cycle_id=c.id,updated_at=now()
        from public.club_orders o where o.id=x.order_id and o.organisation_id=x.organisation_id
          and x.organisation_id=p_organisation_id and x.supplier_id=p_supplier_id and x.supplier_product_id=d.supplier_product_id
          and x.status='outstanding' and x.batch_id is null and o.status in ('paid','fulfilled');
        added_lines:=added_lines+1;
      end loop;
      update public.club_supplier_order_cycles set status='prepared',updated_at=now() where id=c.id returning * into c;
      select * into b from public.club_supplier_order_batches where id=b.id;
      return jsonb_build_object('cycle',to_jsonb(c),'batch',to_jsonb(b),'reused',true,'added_customer_lines',added_lines);
    end if;
    return jsonb_build_object('cycle',to_jsonb(c),'batch',to_jsonb(b),'reused',true,'pending_customer_lines',pending_lines);
  end if;

  insert into public.club_supplier_order_counters(organisation_id,next_value) values(p_organisation_id,2)
    on conflict(organisation_id) do update set next_value=club_supplier_order_counters.next_value+1 returning next_value-1 into n;
  insert into public.club_supplier_order_batches(organisation_id,supplier_id,cycle_id,reference,created_by)
  values(p_organisation_id,p_supplier_id,c.id,'SUP-'||to_char(cycle_date,'YYYYMMDD')||'-'||lpad(n::text,4,'0'),auth.uid()) returning * into b;
  for d in select x.supplier_product_id,sum(x.quantity_required)::integer quantity
    from public.club_supplier_demand x join public.club_orders o on o.id=x.order_id and o.organisation_id=x.organisation_id
    where x.organisation_id=p_organisation_id and x.supplier_id=p_supplier_id and x.status='outstanding'
      and x.batch_id is null and o.status in ('paid','fulfilled') group by x.supplier_product_id
  loop
    insert into public.club_supplier_order_batch_lines(batch_id,supplier_product_id,quantity_ordered,member_quantity,replenishment_quantity)
      values(b.id,d.supplier_product_id,d.quantity,d.quantity,0);
    update public.club_supplier_demand x set batch_id=b.id,cycle_id=c.id,updated_at=now()
      from public.club_orders o where o.id=x.order_id and o.organisation_id=x.organisation_id
        and x.organisation_id=p_organisation_id and x.supplier_id=p_supplier_id and x.supplier_product_id=d.supplier_product_id
        and x.status='outstanding' and x.batch_id is null and o.status in ('paid','fulfilled');
  end loop;
  for r in select rr.* from public.club_supplier_replenishment_rules rr
    join public.club_supplier_products sp on sp.id=rr.supplier_product_id
    where rr.organisation_id=p_organisation_id and rr.enabled and sp.supplier_id=p_supplier_id and sp.sellable and not sp.discontinued
  loop
    select coalesce(sum(quantity_delta),0) into free_stock from public.club_stock_movements
      where organisation_id=p_organisation_id and location_id=r.location_id and product_id=r.product_id;
    select coalesce(sum(greatest(bl.replenishment_quantity-coalesce((select sum(rl.replenishment_quantity_received) from public.club_supplier_receipt_lines rl where rl.batch_line_id=bl.id),0),0)),0) into inbound
      from public.club_supplier_order_batch_lines bl join public.club_supplier_order_batches bb on bb.id=bl.batch_id
      where bb.organisation_id=p_organisation_id and bb.supplier_id=p_supplier_id and bb.status in ('draft','ordered','partially_received') and bl.supplier_product_id=r.supplier_product_id;
    if free_stock+inbound<r.minimum_quantity then needed:=greatest(0,r.target_quantity-free_stock-inbound); else needed:=0; end if;
    if needed>0 then
      insert into public.club_supplier_replenishment_requirements(organisation_id,cycle_id,rule_id,supplier_product_id,location_id,quantity_required)
      values(p_organisation_id,c.id,r.id,r.supplier_product_id,r.location_id,needed)
      on conflict(cycle_id,rule_id) do update set quantity_required=excluded.quantity_required;
      select id into line_id from public.club_supplier_order_batch_lines where batch_id=b.id and supplier_product_id=r.supplier_product_id;
      if line_id is null then
        insert into public.club_supplier_order_batch_lines(batch_id,supplier_product_id,quantity_ordered,member_quantity,replenishment_quantity,replenishment_location_id)
        values(b.id,r.supplier_product_id,needed,0,needed,r.location_id) returning id into line_id;
      else
        update public.club_supplier_order_batch_lines set quantity_ordered=quantity_ordered+needed,replenishment_quantity=replenishment_quantity+needed where id=line_id;
      end if;
      update public.club_supplier_replenishment_requirements set batch_line_id=line_id where cycle_id=c.id and rule_id=r.id;
    end if;
  end loop;
  update public.club_supplier_order_cycles set status='prepared',updated_at=now() where id=c.id returning * into c;
  select * into b from public.club_supplier_order_batches where id=b.id;
  return jsonb_build_object('cycle',to_jsonb(c),'batch',to_jsonb(b),'reused',false,'added_customer_lines',pending_lines);
end;
$$;
revoke all on function public.club_prepare_supplier_cycle(uuid,uuid,timestamptz) from public,anon;
grant execute on function public.club_prepare_supplier_cycle(uuid,uuid,timestamptz) to authenticated;

commit;
