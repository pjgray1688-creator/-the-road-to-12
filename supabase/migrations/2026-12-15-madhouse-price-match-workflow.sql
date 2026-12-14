-- Member price match requests and staff decisions. Apply only after review; no live checkout is enabled by this migration.
begin;
create table if not exists public.club_price_match_requests (
 id uuid primary key default gen_random_uuid(), organisation_id uuid not null references public.club_organisations(id) on delete cascade,
 user_id uuid not null references auth.users(id) on delete restrict, product_id uuid not null,
 product_name text not null, variant jsonb not null default '{}'::jsonb, retailer_name text not null,
 product_url text not null, competitor_total_minor integer not null check (competitor_total_minor>0),
 additional_information text, current_price_minor integer not null check (current_price_minor>=0), supplier_cost_minor integer,
 status text not null default 'pending' check (status in ('pending','approved','counteroffered','declined','expired','checkout_started','redeemed')),
 decision_price_minor integer check (decision_price_minor>0), competitor_available boolean,
 decision_explanation text, decided_by uuid references auth.users(id) on delete set null,
 decided_at timestamptz, redeemed_at timestamptz, created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
 foreign key(product_id,organisation_id) references public.club_commerce_products(id,organisation_id),
 check(jsonb_typeof(variant)='object'), check(additional_information is null or length(additional_information)<=1000),
 check(product_url ~ '^https://[^[:space:]]+$')
);
create index if not exists club_price_match_pending_idx on public.club_price_match_requests(organisation_id,status,created_at) where status='pending';
create index if not exists club_price_match_customer_idx on public.club_price_match_requests(organisation_id,user_id,created_at desc);
create table if not exists public.club_price_match_events (
 id bigint generated always as identity primary key, request_id uuid not null references public.club_price_match_requests(id) on delete cascade,
 actor_user_id uuid references auth.users(id) on delete set null, event_type text not null,
 details jsonb not null default '{}'::jsonb, created_at timestamptz not null default now(), check(jsonb_typeof(details)='object')
);
alter table public.club_price_match_requests enable row level security;
alter table public.club_price_match_events enable row level security;
revoke all on public.club_price_match_requests,public.club_price_match_events from public,anon,authenticated;

create or replace function public.club_submit_price_match_request(p_organisation_id uuid,p_product_id uuid,p_variant jsonb,p_retailer_name text,p_product_url text,p_competitor_total_minor integer,p_additional_information text default null)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare p public.club_commerce_products%rowtype; r public.club_price_match_requests%rowtype;
begin
 if auth.uid() is null or not public.club_has_customer_access(p_organisation_id) then raise exception 'Member access required' using errcode='42501'; end if;
 if p_competitor_total_minor<=0 or length(btrim(p_retailer_name)) not between 2 and 120 or p_product_url !~ '^https://[^[:space:]]+$' or length(p_product_url)>1000 or (p_additional_information is not null and length(p_additional_information)>1000) or jsonb_typeof(coalesce(p_variant,'{}'::jsonb))<>'object' then raise exception 'Request details are invalid' using errcode='22023'; end if;
 select * into p from public.club_commerce_products where id=p_product_id and organisation_id=p_organisation_id and active and 'online'=any(sales_channels) for share;
 if not found then raise exception 'Product is unavailable' using errcode='P0002'; end if;
 insert into public.club_price_match_requests(organisation_id,user_id,product_id,product_name,variant,retailer_name,product_url,competitor_total_minor,additional_information,current_price_minor,supplier_cost_minor)
 values(p_organisation_id,auth.uid(),p.id,p.name,coalesce(p_variant,'{}'::jsonb),btrim(p_retailer_name),btrim(p_product_url),p_competitor_total_minor,nullif(btrim(p_additional_information),''),p.sell_price_minor,p.cost_price_minor) returning * into r;
 insert into public.club_price_match_events(request_id,actor_user_id,event_type,details) values(r.id,auth.uid(),'submitted',jsonb_build_object('product_name',r.product_name,'variant',r.variant,'retailer_name',r.retailer_name,'product_url',r.product_url,'competitor_total_minor',r.competitor_total_minor,'current_price_minor',r.current_price_minor,'supplier_cost_minor',r.supplier_cost_minor));
 return jsonb_build_object('id',r.id,'status',r.status,'created_at',r.created_at);
end $$;

create or replace function public.club_list_price_match_requests(p_organisation_id uuid,p_status text default 'pending')
returns setof jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
begin
 if auth.uid() is null or auth.uid() not in ('db8c0932-ec65-40c7-b054-05b820078e5c'::uuid,'97e7b69f-ce77-4256-8f4c-5ed77b4a7e84'::uuid) or p_organisation_id<>'fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid or not public.club_has_active_role(p_organisation_id,array['gym_admin','owner']) then raise exception 'Price match management is restricted' using errcode='42501'; end if;
 return query select jsonb_build_object('id',r.id,'user_id',r.user_id,'customer_email',u.email,'product_id',r.product_id,'product_name',r.product_name,'variant',r.variant,'retailer_name',r.retailer_name,'product_url',r.product_url,'competitor_total_minor',r.competitor_total_minor,'current_price_minor',p.sell_price_minor,'supplier_cost_minor',p.cost_price_minor,'profit_minor',case when p.cost_price_minor is not null and r.decision_price_minor is not null then r.decision_price_minor-p.cost_price_minor else null end,'margin_basis_points',case when p.cost_price_minor is not null and r.decision_price_minor>0 then round(((r.decision_price_minor-p.cost_price_minor)::numeric/r.decision_price_minor)*10000)::integer else null end,'decision_price_minor',r.decision_price_minor,'decision_explanation',r.decision_explanation,'status',r.status,'created_at',r.created_at,'decided_at',r.decided_at,'audit_history',(select coalesce(jsonb_agg(jsonb_build_object('event_type',e.event_type,'actor_email',actor.email,'details',e.details,'created_at',e.created_at) order by e.created_at),'[]'::jsonb) from public.club_price_match_events e left join auth.users actor on actor.id=e.actor_user_id where e.request_id=r.id))
 from public.club_price_match_requests r join auth.users u on u.id=r.user_id join public.club_commerce_products p on p.id=r.product_id and p.organisation_id=r.organisation_id where r.organisation_id=p_organisation_id and (p_status='all' or r.status=p_status) order by r.created_at;
end $$;

create or replace function public.club_decide_price_match_request(p_request_id uuid,p_decision text,p_price_minor integer,p_competitor_available boolean,p_explanation text)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare r public.club_price_match_requests%rowtype; p public.club_commerce_products%rowtype; new_status text;
begin
 if auth.uid() is null or auth.uid() not in ('db8c0932-ec65-40c7-b054-05b820078e5c'::uuid,'97e7b69f-ce77-4256-8f4c-5ed77b4a7e84'::uuid) then raise exception 'Price match decisions are restricted' using errcode='42501'; end if;
 select * into r from public.club_price_match_requests where id=p_request_id and organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid for update;
 if not found or not public.club_has_active_role(r.organisation_id,array['gym_admin','owner']) or r.status<>'pending' then raise exception 'Request is no longer available' using errcode='P0002'; end if;
 select * into p from public.club_commerce_products where id=r.product_id and organisation_id=r.organisation_id and active for share;
 if not found then raise exception 'Product is no longer available' using errcode='P0002'; end if;
 if p_decision not in ('approve','counter','decline') or p_explanation is null or length(btrim(p_explanation))<2 or length(p_explanation)>1000 then raise exception 'Decision details are invalid' using errcode='22023'; end if;
 if p_decision in ('approve','counter') then
  if p_competitor_available is distinct from true or p_price_minor is null or p_price_minor<=0 or p_price_minor>p.sell_price_minor or (p_decision='approve' and p_price_minor<>r.competitor_total_minor) then raise exception 'Verify identical product availability; approve at competitor total or enter a lower counteroffer' using errcode='22023'; end if;
  new_status:=case when p_decision='approve' then 'approved' else 'counteroffered' end;
 else new_status:='declined'; p_price_minor:=null; end if;
 update public.club_price_match_requests set status=new_status,decision_price_minor=p_price_minor,competitor_available=p_competitor_available,decision_explanation=btrim(p_explanation),decided_by=auth.uid(),decided_at=now(),updated_at=now() where id=r.id returning * into r;
 insert into public.club_price_match_events(request_id,actor_user_id,event_type,details) values(r.id,auth.uid(),new_status,jsonb_build_object('price_minor',r.decision_price_minor,'competitor_available',r.competitor_available,'explanation',r.decision_explanation,'supplier_cost_minor',p.cost_price_minor,'product_name',r.product_name,'variant',r.variant));
 return jsonb_build_object('id',r.id,'status',r.status,'decision_price_minor',r.decision_price_minor);
end $$;

create or replace function public.club_list_member_price_match_offers(p_organisation_id uuid)
returns setof jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
begin
 if auth.uid() is null or not public.club_has_customer_access(p_organisation_id) then raise exception 'Member access required' using errcode='42501'; end if;
 return query select jsonb_build_object('id',r.id,'product_id',r.product_id,'product_name',r.product_name,'variant',r.variant,'price_minor',r.decision_price_minor,'expires_at',null,'status',r.status,'explanation',r.decision_explanation) from public.club_price_match_requests r where r.organisation_id=p_organisation_id and r.user_id=auth.uid() and r.status in ('approved','counteroffered') order by r.decided_at desc;
end $$;

alter table public.club_orders add column if not exists price_match_request_id uuid unique references public.club_price_match_requests(id) on delete restrict;
create or replace function public.club_begin_price_match_checkout(p_request_id uuid,p_location_id uuid,p_idempotency_key text)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare r public.club_price_match_requests%rowtype; p public.club_commerce_products%rowtype; o public.club_orders%rowtype; i public.club_order_items%rowtype; attempt_result jsonb; a public.club_payment_attempts%rowtype;
begin
 if auth.uid() is null or nullif(btrim(p_idempotency_key),'') is null or length(p_idempotency_key)>160 then raise exception 'Checkout is unavailable' using errcode='42501'; end if;
 select * into r from public.club_price_match_requests where id=p_request_id and user_id=auth.uid() and status in ('approved','counteroffered') for update;
 if not found then raise exception 'This approved offer is no longer available' using errcode='P0002'; end if;
 select * into p from public.club_commerce_products where id=r.product_id and organisation_id=r.organisation_id and active and 'online'=any(sales_channels) and stripe_merchant_entity='madhouse_products_services' for share;
 if not found then raise exception 'Product is not available for online purchase' using errcode='P0002'; end if;
 if not exists(select 1 from public.club_locations where id=p_location_id and organisation_id=r.organisation_id and active) then raise exception 'Choose an active gym for collection' using errcode='22023'; end if;
 if exists(select 1 from public.club_orders where price_match_request_id=r.id) then raise exception 'This offer has already been used' using errcode='23505'; end if;
 -- Creates the standard commerce records, then replaces the single line price
 -- inside this same transaction with the exact approved price. No promotion RPC
 -- or customer supplied amount participates in this path.
 attempt_result:=public.club_create_commerce_order(r.organisation_id,p_location_id,null,'member_app','GBP',jsonb_build_array(jsonb_build_object('product_id',p.id,'quantity',1)),'price-match:'||p_idempotency_key);
 select * into o from public.club_orders where id=(attempt_result->'order'->>'id')::uuid for update;
 if o.discount_minor<>0 or o.user_id is distinct from auth.uid() or o.total_minor<>p.sell_price_minor then raise exception 'Price match order could not be validated' using errcode='22023'; end if;
 select * into i from public.club_order_items where order_id=o.id for update;
 if not found or (select count(*) from public.club_order_items where order_id=o.id)<>1 then raise exception 'Price match order is invalid' using errcode='22023'; end if;
 update public.club_order_items set product_name=concat_ws(' · ',r.product_name,nullif(r.variant->>'selected','')),unit_price_minor=r.decision_price_minor,line_total_minor=r.decision_price_minor where id=i.id;
 update public.club_orders set subtotal_minor=r.decision_price_minor,total_minor=r.decision_price_minor,discount_minor=0,price_match_request_id=r.id where id=o.id returning * into o;
 perform public.club_reserve_order_stock(o.id);
 attempt_result:=public.club_create_payment_attempt(r.organisation_id,o.id,0,'card',r.decision_price_minor,'price-match-payment:'||p_idempotency_key);
 select * into a from public.club_payment_attempts where id=(attempt_result->'attempt'->>'id')::uuid for update;
 update public.club_payment_attempts set stripe_merchant_entity='madhouse_products_services' where id=a.id returning * into a;
 update public.club_price_match_requests set status='checkout_started',updated_at=now() where id=r.id;
 insert into public.club_price_match_events(request_id,actor_user_id,event_type,details) values(r.id,auth.uid(),'checkout_started',jsonb_build_object('order_id',o.id,'attempt_id',a.id,'amount_minor',r.decision_price_minor));
 return jsonb_build_object('order',to_jsonb(o),'attempt',to_jsonb(a),'product_name',r.product_name,'price_minor',r.decision_price_minor,'currency','GBP');
end $$;

create or replace function public.club_price_match_order_status_trigger() returns trigger language plpgsql security definer set search_path=pg_catalog,public as $$
declare r public.club_price_match_requests%rowtype;
begin
 if new.price_match_request_id is not null and old.status is distinct from new.status then
  select * into r from public.club_price_match_requests where id=new.price_match_request_id for update;
  if new.status in ('paid','fulfilled') and r.status='checkout_started' then
   update public.club_price_match_requests set status='redeemed',redeemed_at=now(),updated_at=now() where id=r.id;
   insert into public.club_price_match_events(request_id,actor_user_id,event_type,details) values(r.id,new.user_id,'redeemed',jsonb_build_object('order_id',new.id,'amount_minor',new.total_minor));
  elsif new.status='cancelled' and r.status='checkout_started' then
   update public.club_price_match_requests set status='approved',updated_at=now() where id=r.id;
   update public.club_orders set price_match_request_id=null where id=new.id;
   insert into public.club_price_match_events(request_id,actor_user_id,event_type,details) values(r.id,new.user_id,'checkout_cancelled',jsonb_build_object('order_id',new.id));
  end if;
 end if;
 return new;
end $$;
drop trigger if exists club_price_match_order_status on public.club_orders;
create trigger club_price_match_order_status after update of status on public.club_orders for each row execute function public.club_price_match_order_status_trigger();
revoke all on function public.club_submit_price_match_request(uuid,uuid,jsonb,text,text,integer,text),public.club_list_price_match_requests(uuid,text),public.club_decide_price_match_request(uuid,text,integer,boolean,text),public.club_list_member_price_match_offers(uuid) from public,anon,authenticated;
revoke all on function public.club_begin_price_match_checkout(uuid,uuid,text),public.club_price_match_order_status_trigger() from public,anon,authenticated;
grant execute on function public.club_submit_price_match_request(uuid,uuid,jsonb,text,text,integer,text),public.club_list_price_match_requests(uuid,text),public.club_decide_price_match_request(uuid,text,integer,boolean,text),public.club_list_member_price_match_offers(uuid),public.club_begin_price_match_checkout(uuid,uuid,text) to authenticated;
commit;
