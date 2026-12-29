-- Manual PayPal Pay in 3 request flow. This does not call PayPal, create a
-- provider order, or change the member's recurring gym payment arrangement.
begin;
set local lock_timeout='5s';
do $preflight$
begin
 if to_regprocedure('public.club_create_commerce_order(uuid,uuid,uuid,text,text,jsonb,text)') is null
   or to_regclass('public.club_madhouse_transformation_intakes') is null
   or to_regclass('public.club_madhouse_transformation_enrolments') is null
   or to_regclass('public.club_madhouse_apparel_email_outbox') is null then
  raise exception 'Transformation manual PayPal request prerequisites changed';
 end if;
end; $preflight$;

create table if not exists public.club_madhouse_transformation_paypal_requests(
 id uuid primary key default gen_random_uuid(),
 organisation_id uuid not null references public.club_organisations(id) on delete restrict,
 intake_code text not null references public.club_madhouse_transformation_intakes(intake_code) on delete restrict,
 user_id uuid not null references auth.users(id) on delete restrict,
 customer_id uuid,
 commerce_order_id uuid not null unique,
 request_reference text not null unique default ('MH-P3-'||upper(substr(replace(gen_random_uuid()::text,'-',''),1,10))),
 quoted_amount_minor integer not null check(quoted_amount_minor>0), currency text not null check(currency='GBP'),
 payment_status text not null default 'awaiting_paypal' check(payment_status in ('awaiting_paypal','paid','cancelled')),
 payment_method text not null default 'paypal_pay_in_3_manual' check(payment_method='paypal_pay_in_3_manual'),
 email_state text not null default 'queued' check(email_state in ('queued','sending','sent','failed','suppressed')),
 email_attempts integer not null default 0 check(email_attempts>=0), email_next_attempt_at timestamptz,
 email_error_code text, email_sent_at timestamptz, email_provider_reference text,
 confirmed_by uuid references auth.users(id) on delete restrict, confirmed_at timestamptz,
 created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
 foreign key(commerce_order_id,organisation_id) references public.club_orders(id,organisation_id) on delete restrict,
 foreign key(customer_id,organisation_id) references public.club_customers(id,organisation_id) on delete restrict,
 unique(user_id,intake_code)
);
create index if not exists club_madhouse_transformation_paypal_email_retry_idx
 on public.club_madhouse_transformation_paypal_requests(email_next_attempt_at,created_at)
 where email_state in ('queued','failed','sending');
alter table public.club_madhouse_transformation_paypal_requests enable row level security;
revoke all on public.club_madhouse_transformation_paypal_requests from public,anon,authenticated;

create or replace function public.club_request_madhouse_transformation_paypal(p_idempotency_key text)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare org_id uuid:='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid; auth_email text; customer uuid;
 product_row public.club_commerce_products%rowtype; intake public.club_madhouse_transformation_intakes%rowtype;
 prior public.club_madhouse_transformation_paypal_requests%rowtype; order_result jsonb; order_id uuid; quoted integer;
begin
 if auth.uid() is null or length(btrim(coalesce(p_idempotency_key,'')))<16 or length(p_idempotency_key)>160 then
  raise exception 'A confirmed member account and valid request key are required' using errcode='42501';
 end if;
 select lower(btrim(email)) into auth_email from auth.users where id=auth.uid() and email_confirmed_at is not null;
 if auth_email is null then raise exception 'Confirm your R12 email before requesting PayPal Pay in 3' using errcode='42501'; end if;
 select * into product_row from public.club_commerce_products where organisation_id=org_id and sku='MH-TRANSFORMATION-10W-2027' and active and 'online'=any(sales_channels) for share;
 select * into intake from public.club_madhouse_transformation_intakes where organisation_id=org_id and product_id=product_row.id and active order by programme_start desc limit 1 for share;
 if product_row.id is null or intake.intake_code is null then raise exception 'The programme is not accepting purchase requests' using errcode='22023'; end if;
 select c.id into customer from public.club_customers c where c.organisation_id=org_id and c.user_id=auth.uid() order by c.created_at desc limit 1;
 if not exists(select 1 from public.club_membership_holders h join public.club_memberships m on m.id=h.membership_id and m.organisation_id=h.organisation_id
   join public.club_products mp on mp.id=m.product_id and mp.organisation_id=m.organisation_id and mp.kind='membership'
   join public.club_customers c on c.organisation_id=h.organisation_id and (c.id=h.customer_id or (h.customer_id is null and h.user_id is not null and c.user_id=h.user_id))
   join public.club_member_access_projection ap on ap.organisation_id=m.organisation_id and ap.customer_id=c.id and ap.membership_id=m.id and ap.access_allowed
   where h.organisation_id=org_id and coalesce(h.user_id,c.user_id)=auth.uid() and m.status='active' and m.starts_at<=now()
     and (ap.valid_until is null or ap.valid_until>now())) then
  raise exception 'An active Madhouse gym membership is required before programme purchase' using errcode='42501';
 end if;
 select * into prior from public.club_madhouse_transformation_paypal_requests where user_id=auth.uid() and intake_code=intake.intake_code for update;
 if found then
  if prior.payment_status='awaiting_paypal' then return jsonb_build_object('request_id',prior.id,'request_reference',prior.request_reference,'amount_minor',prior.quoted_amount_minor,'status',prior.payment_status,'duplicate',true); end if;
  raise exception 'A programme request or payment already exists for this intake' using errcode='23505';
 end if;
 quoted:=public.club_madhouse_commerce_effective_price(org_id,product_row.id,product_row.sell_price_minor);
 order_result:=public.club_create_commerce_order(org_id,customer,null,'member_app','GBP',jsonb_build_array(jsonb_build_object('product_id',product_row.id,'quantity',1)),'madhouse-programme-paypal:'||btrim(p_idempotency_key));
 order_id:=nullif(order_result->'order'->>'id','')::uuid;
 if order_id is null or coalesce((order_result->'order'->>'total_minor')::integer,0)<>quoted then raise exception 'Programme quote changed; refresh the shop and retry' using errcode='40001'; end if;
 insert into public.club_madhouse_transformation_paypal_requests(organisation_id,intake_code,user_id,customer_id,commerce_order_id,quoted_amount_minor)
 values(org_id,intake.intake_code,auth.uid(),customer,order_id,quoted) returning * into prior;
 insert into public.club_audit_events(organisation_id,actor_user_id,actor_role,action,target_type,target_id,metadata)
 values(org_id,auth.uid(),'member','madhouse.transformation.paypal_requested','programme_payment_request',prior.id,
   jsonb_build_object('request_reference',prior.request_reference,'intake_code',prior.intake_code,'quoted_amount_minor',prior.quoted_amount_minor,'currency',prior.currency));
 return jsonb_build_object('request_id',prior.id,'request_reference',prior.request_reference,'amount_minor',prior.quoted_amount_minor,'status',prior.payment_status,'duplicate',false);
end; $$;
revoke all on function public.club_request_madhouse_transformation_paypal(text) from public,anon;
grant execute on function public.club_request_madhouse_transformation_paypal(text) to authenticated;

create or replace function public.club_confirm_madhouse_transformation_paypal(p_request_id uuid,p_payment_reference text)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare r public.club_madhouse_transformation_paypal_requests%rowtype; payment_id uuid; org_id uuid:='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid;
begin
 if auth.uid() is null or not public.club_capability_allowed(org_id,auth.uid(),'payments.take') then raise exception 'Payment confirmation is not permitted' using errcode='42501'; end if;
 if nullif(btrim(p_payment_reference),'') is null or length(p_payment_reference)>200 then raise exception 'Enter the verified PayPal payment reference' using errcode='22023'; end if;
 select * into r from public.club_madhouse_transformation_paypal_requests where id=p_request_id and organisation_id=org_id for update;
 if r.id is null then raise exception 'Programme payment request not found' using errcode='P0002'; end if;
 if r.payment_status='paid' then return jsonb_build_object('duplicate',true,'request_id',r.id,'payment_status','paid'); end if;
 if r.payment_status<>'awaiting_paypal' then raise exception 'This PayPal request is no longer payable' using errcode='22023'; end if;
 if exists(select 1 from public.club_payments where organisation_id=org_id and external_reference='paypal-manual:'||lower(btrim(p_payment_reference))) then raise exception 'This PayPal reference is already recorded' using errcode='23505'; end if;
 insert into public.club_payments(order_id,organisation_id,method,external_reference,amount_minor,currency,status,metadata)
 values(r.commerce_order_id,org_id,'other','paypal-manual:'||lower(btrim(p_payment_reference)),r.quoted_amount_minor,r.currency,'paid',
   jsonb_build_object('provider','paypal','payment_plan','pay_in_3','provider_reference',btrim(p_payment_reference),'request_reference',r.request_reference,'intake_code',r.intake_code)) returning id into payment_id;
 update public.club_orders set status='paid',updated_at=now() where id=r.commerce_order_id and organisation_id=org_id and status='pending_payment';
 if not found then raise exception 'The programme order is no longer pending; payment was not confirmed' using errcode='40001'; end if;
 update public.club_madhouse_transformation_paypal_requests set payment_status='paid',confirmed_by=auth.uid(),confirmed_at=now(),updated_at=now() where id=r.id;
 insert into public.club_audit_events(organisation_id,actor_user_id,actor_role,action,target_type,target_id,metadata)
 values(org_id,auth.uid(),'staff','madhouse.transformation.paypal_confirmed','programme_payment_request',r.id,
   jsonb_build_object('request_reference',r.request_reference,'payment_reference',btrim(p_payment_reference),'amount_minor',r.quoted_amount_minor,'payment_id',payment_id,'order_id',r.commerce_order_id));
 return jsonb_build_object('duplicate',false,'request_id',r.id,'payment_status','paid','payment_id',payment_id);
end; $$;
revoke all on function public.club_confirm_madhouse_transformation_paypal(uuid,text) from public,anon;
grant execute on function public.club_confirm_madhouse_transformation_paypal(uuid,text) to authenticated;

create or replace function public.club_list_madhouse_transformation_paypal_requests(p_organisation_id uuid)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public as $$
begin
 if auth.uid() is null or p_organisation_id<>'fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid
   or not public.club_capability_allowed(p_organisation_id,auth.uid(),'payments.take') then raise exception 'Programme payment management is not permitted' using errcode='42501'; end if;
 return coalesce((select jsonb_agg(jsonb_build_object('id',r.id,'reference',r.request_reference,'intake_code',r.intake_code,
   'member_name',coalesce(c.display_name,u.email),'email',u.email,'amount_minor',r.quoted_amount_minor,'payment_status',r.payment_status,
   'email_state',r.email_state,'created_at',r.created_at,'commerce_order_id',r.commerce_order_id) order by r.created_at desc)
   from public.club_madhouse_transformation_paypal_requests r join auth.users u on u.id=r.user_id
   left join public.club_customers c on c.id=r.customer_id and c.organisation_id=r.organisation_id where r.organisation_id=p_organisation_id),'[]'::jsonb);
end; $$;
revoke all on function public.club_list_madhouse_transformation_paypal_requests(uuid) from public,anon;
grant execute on function public.club_list_madhouse_transformation_paypal_requests(uuid) to authenticated;
commit;
