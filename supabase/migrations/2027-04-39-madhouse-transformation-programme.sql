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
  '25 January – 4 April 2027. Includes two one-to-one PT sessions per week, one optional class per week, a training plan, a nutrition plan, weekly check-ins and daily support. Best transformation wins £250 cash and free entry to the next transformation programme.',
  'Programmes',true,false,32500,'GBP','madhouse_products_services',array['online'],'pt_transformation')
on conflict(organisation_id,sku) do update set name=excluded.name,description=excluded.description,category=excluded.category,
  active=true,stock_tracked=false,currency='GBP',stripe_merchant_entity='madhouse_products_services',sales_channels=array['online'],
  reporting_category='pt_transformation',updated_at=now();
drop policy if exists club_madhouse_transformation_catalogue_select on public.club_commerce_products;
create policy club_madhouse_transformation_catalogue_select on public.club_commerce_products for select to authenticated
using(organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid and sku='MH-TRANSFORMATION-10W-2027' and active and 'online'=any(sales_channels));

create table if not exists public.club_madhouse_transformation_intakes(
  intake_code text primary key check(intake_code ~ '^madhouse-10-week-[a-z0-9-]+$'),
  organisation_id uuid not null references public.club_organisations(id) on delete restrict,
  product_id uuid not null,
  programme_start date not null,
  programme_end date not null check(programme_end>=programme_start),
  early_bird_price_minor integer not null check(early_bird_price_minor>0),
  standard_price_minor integer not null check(standard_price_minor>=early_bird_price_minor),
  early_bird_through date not null,
  active boolean not null default true,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  foreign key(product_id,organisation_id) references public.club_commerce_products(id,organisation_id) on delete restrict
);
alter table public.club_madhouse_transformation_intakes enable row level security;
revoke all on public.club_madhouse_transformation_intakes from public,anon,authenticated;
insert into public.club_madhouse_transformation_intakes(intake_code,organisation_id,product_id,programme_start,programme_end,early_bird_price_minor,standard_price_minor,early_bird_through,active)
select 'madhouse-10-week-2027',p.organisation_id,p.id,date '2027-01-25',date '2027-04-04',32500,40000,date '2027-01-10',true
from public.club_commerce_products p where p.organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb' and p.sku='MH-TRANSFORMATION-10W-2027'
on conflict(intake_code) do update set product_id=excluded.product_id,programme_start=excluded.programme_start,programme_end=excluded.programme_end,
 early_bird_price_minor=excluded.early_bird_price_minor,standard_price_minor=excluded.standard_price_minor,early_bird_through=excluded.early_bird_through,active=true,updated_at=now();
alter table public.club_orders add column if not exists madhouse_programme_intake_code text;
do $order_intake_fk$
begin
 if not exists(select 1 from pg_constraint where conrelid='public.club_orders'::regclass and conname='club_orders_madhouse_programme_intake_fk') then
  alter table public.club_orders add constraint club_orders_madhouse_programme_intake_fk
   foreign key(madhouse_programme_intake_code) references public.club_madhouse_transformation_intakes(intake_code) on delete restrict;
 end if;
end; $order_intake_fk$;

create or replace function public.club_madhouse_commerce_effective_price(p_organisation_id uuid,p_product_id uuid,p_catalogue_price integer)
returns integer language sql stable security definer set search_path=pg_catalog,public as $$
  select case when i.intake_code is not null then
    case when (now() at time zone 'Europe/London')::date<=i.early_bird_through then i.early_bird_price_minor else i.standard_price_minor end
    else p_catalogue_price end
  from (select 1) seed left join lateral (select x.* from public.club_madhouse_transformation_intakes x
    where x.organisation_id=p_organisation_id and x.product_id=p_product_id and x.active order by x.programme_start desc limit 1) i on true
$$;
revoke all on function public.club_madhouse_commerce_effective_price(uuid,uuid,integer) from public,anon;
grant execute on function public.club_madhouse_commerce_effective_price(uuid,uuid,integer) to authenticated,service_role;
create or replace function public.club_get_madhouse_transformation_offer()
returns jsonb language sql stable security definer set search_path=pg_catalog,public as $$
  select jsonb_build_object('product_id',p.id,'sku',p.sku,'name',p.name,'description',p.description,'intake_code',i.intake_code,
    'price_minor',public.club_madhouse_commerce_effective_price(p.organisation_id,p.id,p.sell_price_minor),
    'early_bird_price_minor',i.early_bird_price_minor,'regular_price_minor',i.standard_price_minor,'early_bird_through',i.early_bird_through,
    'starts_on',i.programme_start,'ends_on',i.programme_end,'currency',p.currency,'available',p.active and i.active)
  from public.club_commerce_products p join public.club_madhouse_transformation_intakes i on i.product_id=p.id and i.organisation_id=p.organisation_id
  where p.organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid and i.active order by i.programme_start desc limit 1
$$;
revoke all on function public.club_get_madhouse_transformation_offer() from public;
grant execute on function public.club_get_madhouse_transformation_offer() to anon,authenticated,service_role;

create table if not exists public.club_madhouse_transformation_enrolments(
  id uuid primary key default gen_random_uuid(),organisation_id uuid not null references public.club_organisations(id) on delete restrict,
  order_id uuid not null unique,user_id uuid not null references auth.users(id) on delete restrict,customer_id uuid,
  programme_code text not null,
  programme_start date not null default date '2027-01-25',programme_end date not null default date '2027-04-04',
  intake_code text not null references public.club_madhouse_transformation_intakes(intake_code) on delete restrict,
  payment_status text not null check(payment_status in ('paid','refunded')),
  pt_credits_granted integer not null default 20 check(pt_credits_granted between 0 and 20),
  class_credits_granted integer not null default 10 check(class_credits_granted between 0 and 10),
  created_at timestamptz not null default now(),updated_at timestamptz not null default now(),
  foreign key(order_id,organisation_id) references public.club_orders(id,organisation_id) on delete restrict,
  foreign key(customer_id,organisation_id) references public.club_customers(id,organisation_id) on delete restrict
);
alter table public.club_madhouse_transformation_enrolments enable row level security;
revoke all on public.club_madhouse_transformation_enrolments from public,anon,authenticated;

create or replace function public.club_stamp_madhouse_transformation_intake()
returns trigger language plpgsql security definer set search_path=pg_catalog,public as $$
declare intake text;
begin
 if new.organisation_id<>'fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid or new.sku<>'MH-TRANSFORMATION-10W-2027' then return new; end if;
 select i.intake_code into intake from public.club_madhouse_transformation_intakes i where i.product_id=new.product_id and i.organisation_id=new.organisation_id and i.active order by i.programme_start desc limit 1;
 if intake is null then raise exception 'The transformation intake is unavailable'; end if;
 update public.club_orders set madhouse_programme_intake_code=intake,updated_at=now() where id=new.order_id and organisation_id=new.organisation_id and user_id is not null;
 if not found then raise exception 'Programme checkout requires its signed-in order owner'; end if;
 return new;
end; $$;
alter function public.club_stamp_madhouse_transformation_intake() owner to postgres;
revoke all on function public.club_stamp_madhouse_transformation_intake() from public,anon,authenticated;
drop trigger if exists club_stamp_madhouse_transformation_intake on public.club_order_items;
create trigger club_stamp_madhouse_transformation_intake after insert on public.club_order_items for each row execute function public.club_stamp_madhouse_transformation_intake();

create or replace function public.club_sync_madhouse_transformation_enrolment()
returns trigger language plpgsql security definer set search_path=pg_catalog,public as $$
declare programme_item boolean; selected_intake text;
begin
  if new.organisation_id<>'fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid then return new; end if;
  select i.intake_code into selected_intake from public.club_order_items oi join public.club_commerce_products p on p.id=oi.product_id and p.organisation_id=oi.organisation_id
    where oi.order_id=new.id and oi.organisation_id=new.organisation_id and p.sku='MH-TRANSFORMATION-10W-2027' and oi.quantity=1 limit 1;
  programme_item:=selected_intake is not null;
  selected_intake:=new.madhouse_programme_intake_code;
  programme_item:=programme_item and selected_intake is not null;
  if not programme_item then return new; end if;
  if new.status in ('paid','fulfilled') then
    if new.user_id is null then raise exception 'Programme enrolment requires a signed-in member'; end if;
    insert into public.club_madhouse_transformation_enrolments(organisation_id,order_id,user_id,customer_id,programme_code,intake_code,programme_start,programme_end,payment_status)
      select new.organisation_id,new.id,new.user_id,new.customer_id,i.intake_code,i.intake_code,i.programme_start,i.programme_end,'paid'
      from public.club_madhouse_transformation_intakes i where i.intake_code=selected_intake on conflict(order_id) do nothing;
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
declare owner_id uuid; is_programme boolean; current_intake text;
begin
  if new.organisation_id<>'fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid then return new; end if;
  select exists(select 1 from public.club_commerce_products p where p.id=new.product_id and p.organisation_id=new.organisation_id and p.sku='MH-TRANSFORMATION-10W-2027') into is_programme;
  if not is_programme then return new; end if;
  select intake_code into current_intake from public.club_madhouse_transformation_intakes where product_id=new.product_id and organisation_id=new.organisation_id and active order by programme_start desc limit 1;
  if current_intake is null then raise exception 'The transformation programme is not accepting purchases'; end if;
  if new.quantity<>1 then raise exception 'The transformation programme is a single-person enrolment'; end if;
  select user_id into owner_id from public.club_orders where id=new.order_id and organisation_id=new.organisation_id for update;
  if owner_id is null then raise exception 'Programme checkout requires a signed-in member'; end if;
  perform pg_advisory_xact_lock(hashtextextended(new.organisation_id::text||':'||owner_id::text||':'||new.product_id::text,0));
  if not exists(select 1 from public.club_membership_holders h join public.club_memberships m on m.id=h.membership_id and m.organisation_id=h.organisation_id
      join public.club_products mp on mp.id=m.product_id and mp.organisation_id=m.organisation_id and mp.kind='membership'
      join public.club_customers c on c.organisation_id=h.organisation_id and (c.id=h.customer_id or (h.customer_id is null and h.user_id is not null and c.user_id=h.user_id))
      join public.club_member_access_projection ap on ap.organisation_id=m.organisation_id and ap.customer_id=c.id and ap.membership_id=m.id and ap.access_allowed
      where h.organisation_id=new.organisation_id and coalesce(h.user_id,c.user_id)=owner_id and m.status='active' and m.starts_at<=now()
        and (ap.valid_until is null or ap.valid_until>now())) then
    raise exception 'An active Madhouse gym membership is required before buying this programme' using errcode='42501';
  end if;
  if exists(select 1 from public.club_order_items prior join public.club_orders o on o.id=prior.order_id and o.organisation_id=prior.organisation_id
    where prior.organisation_id=new.organisation_id and prior.product_id=new.product_id and prior.order_id<>new.order_id
      and o.user_id=owner_id and (o.status='pending_payment' or (o.status in ('paid','fulfilled') and exists(select 1 from public.club_madhouse_transformation_enrolments e where e.order_id=o.id and e.intake_code=current_intake)))) then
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
    'member_name',coalesce(c.display_name,u.email),'member_email',u.email,'payment_status',e.payment_status,'payment_method',coalesce((select case when p.metadata->>'provider'='paypal' then 'PayPal Pay in 3' else p.method end from public.club_payments p where p.order_id=o.id and p.organisation_id=o.organisation_id and p.status='paid' order by p.created_at desc limit 1),'Stripe'),'amount_minor',o.total_minor,
    'currency',o.currency,'membership_status',coalesce((select m.status from public.club_membership_holders h join public.club_memberships m on m.id=h.membership_id and m.organisation_id=h.organisation_id where h.organisation_id=e.organisation_id and (h.user_id=e.user_id or h.customer_id=e.customer_id) and m.status in ('active','suspended','cancelled') order by m.starts_at desc limit 1),'none'),
    'intake_code',e.intake_code,'pt_credits_granted',e.pt_credits_granted,'class_credits_granted',e.class_credits_granted,
    'programme_start',e.programme_start,'programme_end',e.programme_end,'created_at',e.created_at)
    order by e.created_at desc) from public.club_madhouse_transformation_enrolments e join public.club_orders o on o.id=e.order_id and o.organisation_id=e.organisation_id
      join auth.users u on u.id=e.user_id left join public.club_customers c on c.id=e.customer_id and c.organisation_id=e.organisation_id
      where e.organisation_id=p_organisation_id),'[]'::jsonb);
end; $$;
revoke all on function public.club_list_madhouse_transformation_enrolments(uuid) from public,anon;
grant execute on function public.club_list_madhouse_transformation_enrolments(uuid) to authenticated;

-- Transformation participants use the shared PT rota; they are not assigned to one coach.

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
