-- One canonical Madhouse programme SKU and verified-payment enrolment path.
begin;
set local lock_timeout='5s';
do $preflight$
begin
  if not exists(select 1 from public.club_organisations where id='fa44592a-1593-4ad3-a621-63a4a4bcbceb' and slug='madhouse-gym' and active)
     or to_regprocedure('public.club_create_commerce_order(uuid,uuid,uuid,text,text,jsonb,text)') is null
     or to_regprocedure('public.club_begin_stripe_commerce_split_attempt(uuid,uuid,jsonb,integer,text)') is null then
    raise exception 'Madhouse transformation checkout prerequisites changed';
  end if;
  if not exists(select 1 from information_schema.columns where table_schema='public' and table_name='club_commerce_products' and column_name='sales_channels')
     or not exists(select 1 from information_schema.columns where table_schema='public' and table_name='club_commerce_products' and column_name='stripe_merchant_entity') then
    raise exception 'Madhouse online Products & Services route is unavailable';
  end if;
end;
$preflight$;

insert into public.club_commerce_products(organisation_id,sku,name,description,category,active,stock_tracked,sell_price_minor,currency,stripe_merchant_entity,sales_channels,reporting_category)
values('fa44592a-1593-4ad3-a621-63a4a4bcbceb','MH-TRANSFORMATION-10W-2027','Madhouse 10 Week Transformation Programme',
  '25 January – 4 April 2027. Includes 20 one-to-one PT sessions, 10 optional weekly classes, a diet plan, a training plan, weekly check-ins and daily support. Best transformation wins £250 cash and free entry to the next transformation programme.',
  'Programmes',true,false,32500,'GBP','madhouse_products_services',array['online'],'pt_transformation')
on conflict(organisation_id,sku) do update set name=excluded.name,description=excluded.description,category=excluded.category,
  active=true,stock_tracked=false,currency='GBP',stripe_merchant_entity='madhouse_products_services',sales_channels=array['online'],
  reporting_category='pt_transformation',updated_at=now();
drop policy if exists club_madhouse_transformation_catalogue_select on public.club_commerce_products;
create policy club_madhouse_transformation_catalogue_select on public.club_commerce_products for select to authenticated
using(organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid and sku='MH-TRANSFORMATION-10W-2027' and active and 'online'=any(sales_channels));

create or replace function public.club_madhouse_commerce_effective_price(p_organisation_id uuid,p_product_id uuid,p_catalogue_price integer)
returns integer language sql stable security definer set search_path=pg_catalog,public as $$
  select case when p_organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid and exists(
    select 1 from public.club_commerce_products p where p.id=p_product_id and p.organisation_id=p_organisation_id and p.sku='MH-TRANSFORMATION-10W-2027')
    then case when (now() at time zone 'Europe/London')::date<=date '2027-01-10' then 32500 else 40000 end
    else p_catalogue_price end
$$;
revoke all on function public.club_madhouse_commerce_effective_price(uuid,uuid,integer) from public,anon;
grant execute on function public.club_madhouse_commerce_effective_price(uuid,uuid,integer) to authenticated,service_role;
create or replace function public.club_get_madhouse_transformation_offer()
returns jsonb language sql stable security definer set search_path=pg_catalog,public as $$
  select jsonb_build_object('product_id',p.id,'sku',p.sku,'name',p.name,'description',p.description,
    'price_minor',public.club_madhouse_commerce_effective_price(p.organisation_id,p.id,p.sell_price_minor),
    'early_bird_price_minor',32500,'regular_price_minor',40000,'early_bird_through','2027-01-10',
    'starts_on','2027-01-25','ends_on','2027-04-04','currency',p.currency,'available',p.active)
  from public.club_commerce_products p where p.organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid and p.sku='MH-TRANSFORMATION-10W-2027'
$$;
revoke all on function public.club_get_madhouse_transformation_offer() from public;
grant execute on function public.club_get_madhouse_transformation_offer() to anon,authenticated,service_role;

create table if not exists public.club_madhouse_transformation_enrolments(
  id uuid primary key default gen_random_uuid(),organisation_id uuid not null references public.club_organisations(id) on delete restrict,
  order_id uuid not null unique,user_id uuid not null references auth.users(id) on delete restrict,customer_id uuid,
  programme_code text not null default 'madhouse-10-week-2027' check(programme_code='madhouse-10-week-2027'),
  programme_start date not null default date '2027-01-25',programme_end date not null default date '2027-04-04',
  payment_status text not null check(payment_status in ('paid','refunded')),
  assigned_coach_user_id uuid references auth.users(id) on delete set null,created_at timestamptz not null default now(),updated_at timestamptz not null default now(),
  foreign key(order_id,organisation_id) references public.club_orders(id,organisation_id) on delete restrict,
  foreign key(customer_id,organisation_id) references public.club_customers(id,organisation_id) on delete restrict
);
alter table public.club_madhouse_transformation_enrolments enable row level security;
revoke all on public.club_madhouse_transformation_enrolments from public,anon,authenticated;

create or replace function public.club_sync_madhouse_transformation_enrolment()
returns trigger language plpgsql security definer set search_path=pg_catalog,public as $$
declare programme_item boolean;
begin
  if new.organisation_id<>'fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid then return new; end if;
  select exists(select 1 from public.club_order_items i join public.club_commerce_products p on p.id=i.product_id and p.organisation_id=i.organisation_id
    where i.order_id=new.id and i.organisation_id=new.organisation_id and p.sku='MH-TRANSFORMATION-10W-2027' and i.quantity=1) into programme_item;
  if not programme_item then return new; end if;
  if new.status in ('paid','fulfilled') then
    if new.user_id is null then raise exception 'Programme enrolment requires a signed-in member'; end if;
    insert into public.club_madhouse_transformation_enrolments(organisation_id,order_id,user_id,customer_id,payment_status)
      values(new.organisation_id,new.id,new.user_id,new.customer_id,'paid') on conflict(order_id) do nothing;
  elsif new.status='refunded' then
    update public.club_madhouse_transformation_enrolments set payment_status='refunded',updated_at=now() where order_id=new.id;
  end if;
  return new;
end; $$;
alter function public.club_sync_madhouse_transformation_enrolment() owner to postgres;
revoke all on function public.club_sync_madhouse_transformation_enrolment() from public,anon,authenticated;
drop trigger if exists club_sync_madhouse_transformation_enrolment on public.club_orders;
create trigger club_sync_madhouse_transformation_enrolment after update of status on public.club_orders for each row
when(old.status is distinct from new.status) execute function public.club_sync_madhouse_transformation_enrolment();

create or replace function public.club_guard_madhouse_transformation_duplicate_order()
returns trigger language plpgsql security definer set search_path=pg_catalog,public as $$
declare owner_id uuid; is_programme boolean;
begin
  if new.organisation_id<>'fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid then return new; end if;
  select exists(select 1 from public.club_commerce_products p where p.id=new.product_id and p.organisation_id=new.organisation_id and p.sku='MH-TRANSFORMATION-10W-2027') into is_programme;
  if not is_programme then return new; end if;
  if new.quantity<>1 then raise exception 'The transformation programme is a single-person enrolment'; end if;
  select user_id into owner_id from public.club_orders where id=new.order_id and organisation_id=new.organisation_id for update;
  if owner_id is null then raise exception 'Programme checkout requires a signed-in member'; end if;
  perform pg_advisory_xact_lock(hashtextextended(new.organisation_id::text||':'||owner_id::text||':'||new.product_id::text,0));
  if exists(select 1 from public.club_order_items prior join public.club_orders o on o.id=prior.order_id and o.organisation_id=prior.organisation_id
    where prior.organisation_id=new.organisation_id and prior.product_id=new.product_id and prior.order_id<>new.order_id
      and o.user_id=owner_id and o.status in ('pending_payment','paid','fulfilled')) then
    raise exception 'A programme purchase already exists for this member';
  end if;
  return new;
end; $$;
alter function public.club_guard_madhouse_transformation_duplicate_order() owner to postgres;
revoke all on function public.club_guard_madhouse_transformation_duplicate_order() from public,anon,authenticated;
drop trigger if exists club_guard_madhouse_transformation_duplicate_order on public.club_order_items;
create trigger club_guard_madhouse_transformation_duplicate_order before insert on public.club_order_items for each row
execute function public.club_guard_madhouse_transformation_duplicate_order();

create or replace function public.club_list_madhouse_transformation_enrolments(p_organisation_id uuid)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public as $$
begin
  if auth.uid() is null or p_organisation_id<>'fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid
     or not public.club_capability_allowed(p_organisation_id,auth.uid(),'memberships.manage') then raise exception 'Programme administration is not permitted' using errcode='42501'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('id',e.id,'order_id',e.order_id,'user_id',e.user_id,'customer_id',e.customer_id,
    'member_name',coalesce(c.display_name,u.email),'member_email',u.email,'payment_status',e.payment_status,'amount_minor',o.total_minor,
    'currency',o.currency,'assigned_coach_user_id',e.assigned_coach_user_id,'coach_name',(select coalesce(nullif(coach.raw_user_meta_data->>'full_name',''),coach.email) from auth.users coach where coach.id=e.assigned_coach_user_id),'programme_start',e.programme_start,'programme_end',e.programme_end,'created_at',e.created_at)
    order by e.created_at desc) from public.club_madhouse_transformation_enrolments e join public.club_orders o on o.id=e.order_id and o.organisation_id=e.organisation_id
      join auth.users u on u.id=e.user_id left join public.club_customers c on c.id=e.customer_id and c.organisation_id=e.organisation_id
      where e.organisation_id=p_organisation_id),'[]'::jsonb);
end; $$;
revoke all on function public.club_list_madhouse_transformation_enrolments(uuid) from public,anon;
grant execute on function public.club_list_madhouse_transformation_enrolments(uuid) to authenticated;

create or replace function public.club_list_madhouse_transformation_coaches(p_organisation_id uuid)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public as $$
begin
 if auth.uid() is null or p_organisation_id<>'fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid
  or not public.club_capability_allowed(p_organisation_id,auth.uid(),'memberships.manage') then raise exception 'Programme administration is not permitted' using errcode='42501'; end if;
 return coalesce((select jsonb_agg(jsonb_build_object('user_id',staff.user_id,'name',coalesce(nullif(u.raw_user_meta_data->>'full_name',''),nullif(u.raw_user_meta_data->>'name',''),u.email)) order by u.email)
  from public.club_members staff join auth.users u on u.id=staff.user_id where staff.organisation_id=p_organisation_id and staff.active and staff.role in ('trainer','gym_admin','owner')),'[]'::jsonb);
end; $$;
revoke all on function public.club_list_madhouse_transformation_coaches(uuid) from public,anon;
grant execute on function public.club_list_madhouse_transformation_coaches(uuid) to authenticated;

create or replace function public.club_assign_madhouse_transformation_coach(p_organisation_id uuid,p_enrolment_id uuid,p_coach_user_id uuid)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare result public.club_madhouse_transformation_enrolments%rowtype;
begin
  if auth.uid() is null or p_organisation_id<>'fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid
    or not public.club_capability_allowed(p_organisation_id,auth.uid(),'memberships.manage') then raise exception 'Programme assignment is not permitted' using errcode='42501'; end if;
  if p_coach_user_id is not null and not exists(select 1 from public.club_members staff where staff.organisation_id=p_organisation_id and staff.user_id=p_coach_user_id and staff.active and staff.role in ('trainer','gym_admin','owner')) then raise exception 'Coach is not active in Madhouse' using errcode='22023'; end if;
  update public.club_madhouse_transformation_enrolments set assigned_coach_user_id=p_coach_user_id,updated_at=now()
    where id=p_enrolment_id and organisation_id=p_organisation_id returning * into result;
  if result.id is null then raise exception 'Programme enrolment not found' using errcode='P0002'; end if;
  insert into public.club_audit_events(organisation_id,actor_user_id,action,target_type,target_id,metadata)
    values(p_organisation_id,auth.uid(),'madhouse.transformation.coach_assigned','programme_enrolment',result.id,
      jsonb_build_object('coach_user_id',p_coach_user_id,'order_id',result.order_id));
  return to_jsonb(result);
end; $$;
revoke all on function public.club_assign_madhouse_transformation_coach(uuid,uuid,uuid) from public,anon;
grant execute on function public.club_assign_madhouse_transformation_coach(uuid,uuid,uuid) to authenticated;

-- Preserve existing validation, idempotency and settlement code. Only the
-- product-specific effective amount in the canonical functions is replaced.
do $patch$
declare d text; count_old integer; old text;
begin
  d:=pg_get_functiondef('public.club_create_commerce_order(uuid,uuid,uuid,text,text,jsonb,text)'::regprocedure);
  old:='v_product.sell_price_minor';
  count_old:=(length(d)-length(replace(d,old,'')))/length(old);
  if count_old<3 then raise exception 'Commerce order pricing definition changed; refusing programme price patch'; end if;
  d:=replace(d,old,'public.club_madhouse_commerce_effective_price(v_product.organisation_id,v_product.id,v_product.sell_price_minor)');
  execute d;
  d:=pg_get_functiondef('public.club_evaluate_commerce_promotions(uuid,uuid,uuid,uuid,jsonb,text)'::regprocedure);
  if position('prod.sell_price_minor' in d)=0 then raise exception 'Commerce basket pricing definition changed; refusing programme price patch'; end if;
  d:=replace(d,'prod.sell_price_minor','public.club_madhouse_commerce_effective_price(prod.organisation_id,prod.id,prod.sell_price_minor)');
  execute d;
  d:=pg_get_functiondef('public.club_begin_stripe_commerce_split_attempt(uuid,uuid,jsonb,integer,text)'::regprocedure);
  old:='  if auth.uid() is null or nullif(btrim(p_idempotency_key),'''') is null';
  if position(old in d)=0 then raise exception 'Stripe checkout authorization expression changed'; end if;
  d:=replace(d,old,'  if p_balance_amount_minor>0 and exists(select 1 from jsonb_array_elements(p_items) x join public.club_commerce_products p on p.id=(x->>''product_id'')::uuid and p.organisation_id=p_organisation_id where p.sku=''MH-TRANSFORMATION-10W-2027'') then raise exception ''The transformation programme must be paid in full'' using errcode=''22023''; end if;
'||old);
  if position('p.stripe_product_id is not null' in d)=0 or position('p.stripe_price_id is not null' in d)=0
     or position('p.sell_price_minor*item.quantity' in d)=0 then raise exception 'Stripe commerce route changed; refusing programme checkout patch'; end if;
  d:=replace(d,'p.stripe_product_id is not null','(p.sku=''MH-TRANSFORMATION-10W-2027'' or p.stripe_product_id is not null)');
  d:=replace(d,'p.stripe_price_id is not null','(p.sku=''MH-TRANSFORMATION-10W-2027'' or p.stripe_price_id is not null)');
  d:=replace(d,'p.sell_price_minor*item.quantity','public.club_madhouse_commerce_effective_price(p.organisation_id,p.id,p.sell_price_minor)*item.quantity');
  execute d;
end; $$;
commit;
