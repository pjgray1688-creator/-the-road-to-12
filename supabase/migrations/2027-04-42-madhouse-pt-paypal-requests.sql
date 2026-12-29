-- Manual PayPal Pay in 3 payment-link requests for actual Madhouse PT packages.
-- This does not call PayPal or charge a member. Orders remain pending until
-- authorised Club staff verify the external payment and confirm this request.
begin;
set local lock_timeout='5s';

DO $preflight$
begin
  if to_regclass('public.club_commerce_products') is null
    or to_regclass('public.club_commerce_package_rules') is null
    or to_regclass('public.club_orders') is null
    or to_regclass('public.club_order_items') is null
    or to_regclass('public.club_payments') is null
    or to_regclass('public.club_payment_attempts') is null
    or to_regclass('public.club_audit_events') is null
    or to_regclass('public.club_customers') is null
    or to_regclass('public.club_madhouse_transformation_paypal_requests') is null
    or to_regprocedure('public.club_create_commerce_order(uuid,uuid,uuid,text,text,jsonb,text)') is null
    or to_regprocedure('public.club_finalize_paid_order(uuid,uuid)') is null
    or to_regprocedure('public.club_capability_allowed(uuid,uuid,text)') is null then
    raise exception 'Madhouse PT PayPal prerequisites are missing; no objects changed';
  end if;
  if not exists(select 1 from information_schema.columns where table_schema='public' and table_name='club_commerce_products' and column_name='service_id')
    or not exists(select 1 from information_schema.columns where table_schema='public' and table_name='club_commerce_products' and column_name='service_credit_quantity')
    or not exists(select 1 from information_schema.columns where table_schema='public' and table_name='club_commerce_products' and column_name='sales_channels')
    or not exists(select 1 from pg_constraint where conrelid='public.club_payments'::regclass and contype='c'
       and pg_get_constraintdef(oid) ilike '%method%' and pg_get_constraintdef(oid) ilike '%other%') then
    raise exception 'Madhouse PT PayPal catalogue or payment contract differs; no objects changed';
  end if;
  if exists (
    select 1 from (values
      ('club_payment_attempts','organisation_id'),('club_payment_attempts','order_id'),('club_payment_attempts','user_id'),('club_payment_attempts','status'),('club_payment_attempts','external_method'),
      ('club_order_items','order_id'),('club_order_items','organisation_id'),('club_order_items','product_id'),
      ('club_madhouse_transformation_paypal_requests','organisation_id'),('club_madhouse_transformation_paypal_requests','user_id'),('club_madhouse_transformation_paypal_requests','intake_code'),('club_madhouse_transformation_paypal_requests','payment_status'),
      ('club_madhouse_transformation_intakes','organisation_id'),('club_madhouse_transformation_intakes','intake_code'),('club_madhouse_transformation_intakes','product_id')
    ) required(table_name,column_name)
    where not exists(select 1 from information_schema.columns c where c.table_schema='public' and c.table_name=required.table_name and c.column_name=required.column_name)
  ) then
    raise exception 'Madhouse PayPal payment-conflict schema differs; no objects changed';
  end if;
end;
$preflight$;

create table if not exists public.club_madhouse_pt_paypal_requests (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.club_organisations(id) on delete restrict,
  user_id uuid not null references auth.users(id) on delete restrict,
  customer_id uuid not null,
  product_id uuid not null,
  product_name text not null,
  commerce_order_id uuid not null unique,
  request_reference text not null unique default ('MH-PT-P3-'||upper(substr(replace(gen_random_uuid()::text,'-',''),1,10))),
  request_key text not null,
  quoted_amount_minor integer not null check(quoted_amount_minor>0),
  currency text not null check(currency='GBP'),
  payment_status text not null default 'awaiting_paypal' check(payment_status in ('awaiting_paypal','paid','cancelled')),
  email_state text not null default 'queued' check(email_state in ('queued','sending','sent','failed','suppressed')),
  email_attempts integer not null default 0 check(email_attempts>=0),
  email_next_attempt_at timestamptz,
  email_error_code text,
  email_sent_at timestamptz,
  email_provider_reference text,
  confirmed_by uuid references auth.users(id) on delete restrict,
  confirmed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(organisation_id,user_id,request_key),
  foreign key(commerce_order_id,organisation_id) references public.club_orders(id,organisation_id) on delete restrict,
  foreign key(customer_id,organisation_id) references public.club_customers(id,organisation_id) on delete restrict,
  foreign key(product_id,organisation_id) references public.club_commerce_products(id,organisation_id) on delete restrict
);
create unique index if not exists club_madhouse_pt_paypal_one_open_product_uq
  on public.club_madhouse_pt_paypal_requests(organisation_id,user_id,product_id)
  where payment_status='awaiting_paypal';
create index if not exists club_madhouse_pt_paypal_email_retry_idx
  on public.club_madhouse_pt_paypal_requests(email_next_attempt_at,created_at)
  where email_state in ('queued','failed','sending');
alter table public.club_madhouse_pt_paypal_requests enable row level security;
revoke all on public.club_madhouse_pt_paypal_requests from public,anon,authenticated;

-- Serialize manual requests and external checkout attempts on the same
-- member/product key, preventing a PayPal request racing a card checkout.
create or replace function public.club_guard_madhouse_paypal_request_conflict()
returns trigger language plpgsql security definer set search_path=pg_catalog,public as $$
declare org_id uuid; member_id uuid; v_product_id uuid; intake text;
begin
  org_id:=(to_jsonb(new)->>'organisation_id')::uuid;
  member_id:=(to_jsonb(new)->>'user_id')::uuid;
  if org_id<>'fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid or member_id is null then return new; end if;
  if tg_table_name='club_madhouse_transformation_paypal_requests' then
    intake:=to_jsonb(new)->>'intake_code';
    select i.product_id into v_product_id from public.club_madhouse_transformation_intakes i where i.organisation_id=org_id and i.intake_code=intake;
  else
    v_product_id:=(to_jsonb(new)->>'product_id')::uuid;
  end if;
  if v_product_id is null then raise exception 'PayPal request product could not be resolved' using errcode='22023'; end if;
  perform pg_advisory_xact_lock(hashtextextended(org_id::text||':'||member_id::text||':'||v_product_id::text,0));
  if exists(
    select 1 from public.club_payment_attempts a join public.club_order_items oi on oi.order_id=a.order_id and oi.organisation_id=a.organisation_id
    join public.club_orders o on o.id=a.order_id and o.organisation_id=a.organisation_id
    where a.organisation_id=org_id and a.user_id=member_id and a.status='pending' and a.external_method is not null
      and o.status='pending_payment' and oi.product_id=v_product_id
  ) then raise exception 'An external payment is already processing for this package' using errcode='55000'; end if;
  return new;
end; $$;
revoke all on function public.club_guard_madhouse_paypal_request_conflict() from public,anon,authenticated;
drop trigger if exists club_madhouse_transformation_paypal_no_conflicting_checkout on public.club_madhouse_transformation_paypal_requests;
create trigger club_madhouse_transformation_paypal_no_conflicting_checkout before insert on public.club_madhouse_transformation_paypal_requests
for each row execute function public.club_guard_madhouse_paypal_request_conflict();
drop trigger if exists club_madhouse_pt_paypal_no_conflicting_checkout on public.club_madhouse_pt_paypal_requests;
create trigger club_madhouse_pt_paypal_no_conflicting_checkout before insert on public.club_madhouse_pt_paypal_requests
for each row execute function public.club_guard_madhouse_paypal_request_conflict();

create or replace function public.club_guard_madhouse_external_attempt_conflict()
returns trigger language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_product_id uuid; org_id uuid; member_id uuid;
begin
  org_id:=new.organisation_id; member_id:=new.user_id;
  if org_id<>'fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid or member_id is null or new.status<>'pending' or new.external_method is null then return new; end if;
  for v_product_id in
    select distinct oi.product_id from public.club_order_items oi join public.club_commerce_products p on p.id=oi.product_id and p.organisation_id=oi.organisation_id
    where oi.order_id=new.order_id and oi.organisation_id=org_id
      and (p.sku='MH-TRANSFORMATION-10W-2027' or exists(select 1 from public.club_commerce_package_rules r where r.organisation_id=p.organisation_id and r.commerce_product_id=p.id and r.package_kind='pt_block'))
    order by oi.product_id
  loop
    perform pg_advisory_xact_lock(hashtextextended(org_id::text||':'||member_id::text||':'||v_product_id::text,0));
    if exists(
      select 1 from public.club_madhouse_pt_paypal_requests r where r.organisation_id=org_id and r.user_id=member_id and r.product_id=v_product_id and r.payment_status='awaiting_paypal'
      union all
      select 1 from public.club_madhouse_transformation_paypal_requests r join public.club_madhouse_transformation_intakes i on i.organisation_id=r.organisation_id and i.intake_code=r.intake_code
        where r.organisation_id=org_id and r.user_id=member_id and i.product_id=v_product_id and r.payment_status='awaiting_paypal'
    ) then raise exception 'A PayPal payment-link request is already open for this package' using errcode='55000'; end if;
  end loop;
  return new;
end; $$;
revoke all on function public.club_guard_madhouse_external_attempt_conflict() from public,anon,authenticated;
drop trigger if exists club_madhouse_paypal_no_conflicting_external_attempt on public.club_payment_attempts;
create trigger club_madhouse_paypal_no_conflicting_external_attempt before insert or update of status,external_method,order_id on public.club_payment_attempts
for each row execute function public.club_guard_madhouse_external_attempt_conflict();

create or replace function public.club_request_madhouse_pt_paypal(
  p_product_id uuid,p_location_id uuid,p_idempotency_key text
) returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare
  org_id uuid:='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid;
  auth_email text; customer uuid; customer_count integer;
  product_row public.club_commerce_products%rowtype;
  prior public.club_madhouse_pt_paypal_requests%rowtype;
  order_result jsonb; v_order_id uuid; quoted integer;
begin
  if auth.uid() is null or length(btrim(coalesce(p_idempotency_key,''))) not between 16 and 100
    or p_idempotency_key !~ '^[A-Za-z0-9_-]+$' then
    raise exception 'A confirmed member account and valid request key are required' using errcode='42501';
  end if;
  select lower(btrim(email)) into auth_email from auth.users where id=auth.uid() and email_confirmed_at is not null;
  if auth_email is null then raise exception 'Confirm your R12 Member email before requesting PayPal Pay in 3' using errcode='42501'; end if;
  if p_location_id is null or not exists(select 1 from public.club_locations where id=p_location_id and organisation_id=org_id and active) then
    raise exception 'Choose an active Madhouse gym for the PT package' using errcode='22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(org_id::text||':'||auth.uid()::text||':'||p_product_id::text,0));
  select p.* into product_row from public.club_commerce_products p
    join public.club_commerce_package_rules r on r.commerce_product_id=p.id and r.organisation_id=p.organisation_id and r.package_kind='pt_block'
    where p.id=p_product_id and p.organisation_id=org_id and p.active and p.currency='GBP'
      and not p.stock_tracked and p.service_id is not null and p.service_credit_quantity>0 and 'online'=any(p.sales_channels)
    for share of p;
  if product_row.id is null then raise exception 'This product is not an eligible online Madhouse PT package' using errcode='22023'; end if;
  select count(*),(array_agg(c.id order by c.created_at desc))[1] into customer_count,customer from public.club_customers c where c.organisation_id=org_id and c.user_id=auth.uid();
  if customer_count<>1 then raise exception 'A unique linked Madhouse member profile is required for this PT package' using errcode='42501'; end if;

  select * into prior from public.club_madhouse_pt_paypal_requests
    where organisation_id=org_id and user_id=auth.uid() and request_key=p_idempotency_key for update;
  if found then
    if prior.product_id is distinct from p_product_id then raise exception 'PayPal request key was already used for a different package' using errcode='23505'; end if;
    return jsonb_build_object('request_id',prior.id,'request_reference',prior.request_reference,'amount_minor',prior.quoted_amount_minor,
      'status',prior.payment_status,'request_kind','pt_package','product_name',prior.product_name,'duplicate',true);
  end if;
  select * into prior from public.club_madhouse_pt_paypal_requests
    where organisation_id=org_id and user_id=auth.uid() and product_id=p_product_id and payment_status='awaiting_paypal' for update;
  if found then
    return jsonb_build_object('request_id',prior.id,'request_reference',prior.request_reference,'amount_minor',prior.quoted_amount_minor,
      'status',prior.payment_status,'request_kind','pt_package','product_name',prior.product_name,'duplicate',true);
  end if;
  if exists(
    select 1 from public.club_payment_attempts a
    join public.club_orders o on o.id=a.order_id and o.organisation_id=a.organisation_id
    join public.club_order_items oi on oi.order_id=o.id and oi.organisation_id=o.organisation_id
    where a.organisation_id=org_id and a.user_id=auth.uid() and a.status='pending'
      and a.external_method is not null and o.status='pending_payment' and oi.product_id=p_product_id
  ) then raise exception 'A card or provider payment for this PT package is already processing. Check the existing order before requesting another payment method.' using errcode='55000'; end if;

  order_result:=public.club_create_commerce_order(org_id,p_location_id,customer,'member_app','GBP',
    jsonb_build_array(jsonb_build_object('product_id',p_product_id,'quantity',1)),'madhouse-pt-paypal:'||p_idempotency_key);
  v_order_id:=nullif(order_result->'order'->>'id','')::uuid;
  quoted:=nullif(order_result->'order'->>'total_minor','')::integer;
  if v_order_id is null or quoted is null or quoted<=0 or quoted<>product_row.sell_price_minor
    or not exists(select 1 from public.club_order_items oi where oi.order_id=v_order_id and oi.organisation_id=org_id and oi.product_id=p_product_id and oi.quantity=1) then
    raise exception 'The PT package quote changed or does not match the requested product; refresh the shop and retry' using errcode='40001';
  end if;
  insert into public.club_madhouse_pt_paypal_requests(organisation_id,user_id,customer_id,product_id,product_name,commerce_order_id,request_key,quoted_amount_minor)
  values(org_id,auth.uid(),customer,p_product_id,product_row.name,v_order_id,p_idempotency_key,quoted) returning * into prior;
  insert into public.club_audit_events(organisation_id,actor_user_id,actor_role,action,target_type,target_id,location_id,metadata)
  values(org_id,auth.uid(),'member','madhouse.pt_package.paypal_requested','pt_package_payment_request',prior.id,p_location_id,
    jsonb_build_object('request_reference',prior.request_reference,'product_id',prior.product_id,'product_name',prior.product_name,
      'commerce_order_id',prior.commerce_order_id,'quoted_amount_minor',prior.quoted_amount_minor,'currency',prior.currency));
  return jsonb_build_object('request_id',prior.id,'request_reference',prior.request_reference,'amount_minor',prior.quoted_amount_minor,
    'status',prior.payment_status,'request_kind','pt_package','product_name',prior.product_name,'duplicate',false);
end; $$;
revoke all on function public.club_request_madhouse_pt_paypal(uuid,uuid,text) from public,anon;
grant execute on function public.club_request_madhouse_pt_paypal(uuid,uuid,text) to authenticated;

create or replace function public.club_confirm_madhouse_pt_paypal(p_request_id uuid,p_payment_reference text)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare
  r public.club_madhouse_pt_paypal_requests%rowtype; payment_id uuid;
  org_id uuid:='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid;
begin
  if auth.uid() is null or not public.club_capability_allowed(org_id,auth.uid(),'payments.take') then
    raise exception 'PT package payment confirmation is not permitted' using errcode='42501';
  end if;
  if nullif(btrim(p_payment_reference),'') is null or length(p_payment_reference)>200 then
    raise exception 'Enter the verified PayPal payment reference' using errcode='22023';
  end if;
  select * into r from public.club_madhouse_pt_paypal_requests where id=p_request_id and organisation_id=org_id for update;
  if r.id is null then raise exception 'PT package request not found' using errcode='P0002'; end if;
  if r.payment_status='paid' then return jsonb_build_object('duplicate',true,'request_id',r.id,'payment_status','paid'); end if;
  if r.payment_status<>'awaiting_paypal' then raise exception 'This PT package request is no longer payable' using errcode='22023'; end if;
  if exists(select 1 from public.club_payments where organisation_id=org_id and external_reference='paypal-manual:'||lower(btrim(p_payment_reference))) then
    raise exception 'This PayPal reference is already recorded' using errcode='23505';
  end if;
  if not exists(select 1 from public.club_orders o join public.club_order_items oi on oi.order_id=o.id and oi.organisation_id=o.organisation_id
    where o.id=r.commerce_order_id and o.organisation_id=org_id and o.user_id=r.user_id and o.customer_id=r.customer_id
      and o.status='pending_payment' and o.total_minor=r.quoted_amount_minor and oi.product_id=r.product_id and oi.quantity=1) then
    raise exception 'The PT package order is no longer pending or does not match the recorded quote' using errcode='40001';
  end if;
  insert into public.club_payments(order_id,organisation_id,method,external_reference,amount_minor,currency,status,metadata)
  values(r.commerce_order_id,org_id,'other','paypal-manual:'||lower(btrim(p_payment_reference)),r.quoted_amount_minor,r.currency,'paid',
    jsonb_build_object('provider','paypal','payment_plan','pay_in_3_manual','provider_reference',btrim(p_payment_reference),
      'request_reference',r.request_reference,'product_id',r.product_id,'product_name',r.product_name)) returning id into payment_id;
  update public.club_orders set status='paid',updated_at=now() where id=r.commerce_order_id and organisation_id=org_id and status='pending_payment';
  if not found then raise exception 'The PT package order changed; payment was not confirmed' using errcode='40001'; end if;
  perform public.club_finalize_paid_order(r.commerce_order_id,auth.uid());
  update public.club_madhouse_pt_paypal_requests set payment_status='paid',confirmed_by=auth.uid(),confirmed_at=now(),updated_at=now()
    where id=r.id and payment_status='awaiting_paypal';
  if not found then raise exception 'The PT package request changed; payment confirmation was rolled back' using errcode='40001'; end if;
  insert into public.club_audit_events(organisation_id,actor_user_id,actor_role,action,target_type,target_id,location_id,metadata)
  select org_id,auth.uid(),'staff','madhouse.pt_package.paypal_confirmed','pt_package_payment_request',r.id,o.location_id,
    jsonb_build_object('request_reference',r.request_reference,'payment_reference',btrim(p_payment_reference),
      'amount_minor',r.quoted_amount_minor,'payment_id',payment_id,'order_id',r.commerce_order_id,'product_id',r.product_id,'product_name',r.product_name)
  from public.club_orders o where o.id=r.commerce_order_id and o.organisation_id=org_id;
  return jsonb_build_object('duplicate',false,'request_id',r.id,'payment_status','paid','payment_id',payment_id,
    'order_id',r.commerce_order_id,'service_package_finalized',true);
end; $$;
revoke all on function public.club_confirm_madhouse_pt_paypal(uuid,text) from public,anon;
grant execute on function public.club_confirm_madhouse_pt_paypal(uuid,text) to authenticated;

create or replace function public.club_list_madhouse_pt_paypal_requests(p_organisation_id uuid)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public as $$
begin
  if auth.uid() is null or p_organisation_id<>'fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid
    or not public.club_capability_allowed(p_organisation_id,auth.uid(),'payments.take') then
    raise exception 'PT package payment management is not permitted' using errcode='42501';
  end if;
  return coalesce((select jsonb_agg(jsonb_build_object('id',r.id,'reference',r.request_reference,'product_id',r.product_id,
    'product_name',r.product_name,'member_name',coalesce(c.display_name,u.email),'email',u.email,
    'amount_minor',r.quoted_amount_minor,'payment_status',r.payment_status,'email_state',r.email_state,
    'created_at',r.created_at,'order_id',r.commerce_order_id) order by r.created_at desc)
    from public.club_madhouse_pt_paypal_requests r join auth.users u on u.id=r.user_id
    left join public.club_customers c on c.id=r.customer_id and c.organisation_id=r.organisation_id
    where r.organisation_id=p_organisation_id),'[]'::jsonb);
end; $$;
revoke all on function public.club_list_madhouse_pt_paypal_requests(uuid) from public,anon;
grant execute on function public.club_list_madhouse_pt_paypal_requests(uuid) to authenticated;

commit;
