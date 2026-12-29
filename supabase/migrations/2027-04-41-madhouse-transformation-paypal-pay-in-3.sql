-- Reuse the verified PayPal order/capture/webhook pipeline for the one-off
-- programme while reconciling settlement into the canonical commerce ledger.
begin;
set local lock_timeout='5s';
do $preflight$
begin
 if to_regclass('public.club_paypal_pay_in_3_orders') is null or to_regprocedure('public.club_reconcile_paypal_pay_in_3_event(text,text,text,text,integer,text,text,timestamptz)') is null
   or not exists(select 1 from public.club_commerce_products where organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb' and sku='MH-TRANSFORMATION-10W-2027') then
  raise exception 'Madhouse PayPal programme prerequisites changed';
 end if;
end; $preflight$;

alter table public.club_paypal_pay_in_3_orders alter column product_id drop not null;
alter table public.club_paypal_pay_in_3_orders add column if not exists commerce_order_id uuid;
alter table public.club_paypal_pay_in_3_orders add column if not exists commerce_product_id uuid;
do $constraints$
begin
 if not exists(select 1 from pg_constraint where conrelid='public.club_paypal_pay_in_3_orders'::regclass and conname='club_paypal_programme_order_fk') then
  alter table public.club_paypal_pay_in_3_orders add constraint club_paypal_programme_order_fk
   foreign key(commerce_order_id,organisation_id) references public.club_orders(id,organisation_id) on delete restrict;
 end if;
 if not exists(select 1 from pg_constraint where conrelid='public.club_paypal_pay_in_3_orders'::regclass and conname='club_paypal_programme_product_fk') then
  alter table public.club_paypal_pay_in_3_orders add constraint club_paypal_programme_product_fk
   foreign key(commerce_product_id,organisation_id) references public.club_commerce_products(id,organisation_id) on delete restrict;
 end if;
end; $constraints$;
alter table public.club_paypal_pay_in_3_orders drop constraint if exists club_paypal_pay_in_3_orders_canonical_product_code_check;
alter table public.club_paypal_pay_in_3_orders add constraint club_paypal_pay_in_3_orders_canonical_product_code_check check(canonical_product_code in (
 'madhouse.transformation.bronze.v1','madhouse.transformation.silver.v1','madhouse.transformation.gold.v1',
 'madhouse.transformation.10-week-2027.v1','madhouse.membership.yearly.v1','madhouse.membership.golden-ticket-lifetime.v1'));
create unique index if not exists club_paypal_programme_open_order_uq on public.club_paypal_pay_in_3_orders(organisation_id,buyer_user_id,commerce_product_id)
 where commerce_product_id is not null and status in ('prepared','created','approved');

create or replace function public.club_prepare_madhouse_transformation_paypal(p_idempotency_key text)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare org_id uuid:='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid; product_row public.club_commerce_products%rowtype; settings_row public.club_paypal_pay_in_3_settings%rowtype; commerce jsonb; commerce_id uuid; result public.club_paypal_pay_in_3_orders%rowtype;
begin
 if auth.uid() is null or length(btrim(coalesce(p_idempotency_key,'')))<16 or length(p_idempotency_key)>160 then raise exception 'Programme PayPal checkout requires a signed-in buyer and idempotency key' using errcode='42501'; end if;
 if not exists(select 1 from public.club_organisations where id=org_id and slug='madhouse-gym' and active) then raise exception 'Madhouse programme checkout is unavailable'; end if;
 select * into product_row from public.club_commerce_products where organisation_id=org_id and sku='MH-TRANSFORMATION-10W-2027' and active and 'online'=any(sales_channels) for share;
 select * into settings_row from public.club_paypal_pay_in_3_settings where organisation_id=org_id for share;
 if product_row.id is null or settings_row.enabled is distinct from true or settings_row.paypal_approved is distinct from true or settings_row.accountant_approved is distinct from true
   or settings_row.legal_entity_number<>'17383077' or nullif(btrim(settings_row.merchant_account_id),'') is null then raise exception 'PayPal Pay in 3 is not available for this programme or merchant' using errcode='22023'; end if;
 select * into result from public.club_paypal_pay_in_3_orders where organisation_id=org_id and buyer_user_id=auth.uid() and commerce_product_id=product_row.id and status in ('prepared','created','approved') for update;
 if found then return to_jsonb(result); end if;
 commerce:=public.club_create_commerce_order(org_id,null,null,'member_app','GBP',jsonb_build_array(jsonb_build_object('product_id',product_row.id,'quantity',1)),'madhouse-transform-paypal:'||btrim(p_idempotency_key));
 commerce_id:=(commerce->'order'->>'id')::uuid;
 insert into public.club_paypal_pay_in_3_orders(organisation_id,requesting_user_id,buyer_user_id,product_id,commerce_order_id,commerce_product_id,
   canonical_product_code,amount_minor,currency,merchant_account_id,idempotency_key)
 values(org_id,auth.uid(),auth.uid(),null,commerce_id,product_row.id,'madhouse.transformation.10-week-2027.v1',
   (commerce->'order'->>'total_minor')::integer,'GBP',settings_row.merchant_account_id,btrim(p_idempotency_key)) returning * into result;
 return to_jsonb(result);
end; $$;
revoke all on function public.club_prepare_madhouse_transformation_paypal(text) from public,anon;
grant execute on function public.club_prepare_madhouse_transformation_paypal(text) to authenticated;

do $patch$
declare d text; anchor text; insert_at text;
begin
 d:=pg_get_functiondef('public.club_reconcile_paypal_pay_in_3_event(text,text,text,text,integer,text,text,timestamptz)'::regprocedure);
 anchor:='  if p_event_type=''capture_completed'' then';
 if position(anchor in d)=0 or position('o public.club_paypal_pay_in_3_orders%rowtype' in d)=0 then raise exception 'PayPal reconciler definition changed; refusing commerce branch'; end if;
 insert_at:=$branch$
  if o.commerce_order_id is not null then
    if p_event_type='capture_completed' then
      if p_capture_id is null or p_capture_id='' or p_amount_minor is distinct from o.amount_minor or p_currency is distinct from o.currency or p_merchant_account_id is distinct from o.merchant_account_id then raise exception 'PayPal capture does not match its commerce order'; end if;
      if o.status='captured' then if o.provider_capture_id<>p_capture_id then raise exception 'PayPal capture reference conflicts'; end if; return jsonb_build_object('duplicate',true,'order_id',o.commerce_order_id); end if;
      insert into public.club_payments(order_id,organisation_id,method,external_reference,amount_minor,currency,status,metadata)
       values(o.commerce_order_id,o.organisation_id,'other','paypal:'||p_capture_id,o.amount_minor,o.currency,'paid',jsonb_build_object('provider','paypal','paypal_order_id',o.provider_order_id,'paypal_capture_id',p_capture_id,'pay_in_3',true))
       on conflict(organisation_id,external_reference) where external_reference is not null do nothing;
      if not exists(select 1 from public.club_payments where organisation_id=o.organisation_id and order_id=o.commerce_order_id and external_reference='paypal:'||p_capture_id and status='paid' and amount_minor=o.amount_minor) then raise exception 'PayPal capture was not recorded against the commerce order'; end if;
      update public.club_orders set status='paid',updated_at=now() where id=o.commerce_order_id and organisation_id=o.organisation_id and status='pending_payment';
      update public.club_paypal_pay_in_3_orders set status='captured',provider_capture_id=p_capture_id,provider_webhook_event_id=p_provider_event_id,captured_at=coalesce(p_occurred_at,now()) where id=o.id;
      insert into public.club_audit_events(organisation_id,actor_user_id,actor_role,action,target_type,target_id,metadata) values(o.organisation_id,o.buyer_user_id,'member','payment.paypal_pay_in_3_captured','commerce_order',o.commerce_order_id,jsonb_build_object('amount_minor',o.amount_minor,'currency',o.currency,'capture_id',p_capture_id)) on conflict do nothing;
      return jsonb_build_object('duplicate',false,'order_id',o.commerce_order_id,'payment_status','paid');
    end if;
    if p_event_type='capture_failed' then update public.club_paypal_pay_in_3_orders set status='failed',provider_webhook_event_id=p_provider_event_id where id=o.id and status not in ('captured','refunded','partially_refunded'); update public.club_orders set status='cancelled',updated_at=now() where id=o.commerce_order_id and organisation_id=o.organisation_id and status='pending_payment';
    else update public.club_paypal_pay_in_3_orders set status='cancelled',provider_webhook_event_id=p_provider_event_id where id=o.id and status not in ('captured','refunded','partially_refunded'); update public.club_orders set status='cancelled',updated_at=now() where id=o.commerce_order_id and organisation_id=o.organisation_id and status='pending_payment'; end if;
    return jsonb_build_object('duplicate',false,'order_id',o.commerce_order_id,'status',p_event_type);
  end if;
$branch$;
 d:=replace(d,anchor,insert_at||anchor);
 execute d;
end; $patch$;
commit;
