-- Member Shop Balance + Stripe card split, using the canonical order and
-- payment-attempt/hold/capture/webhook pipeline. No top-up is created here.
begin;
do $preflight$
begin
  if to_regclass('public.club_commerce_products') is null
     or to_regclass('public.club_payment_attempts') is null
     or to_regclass('public.club_balance_holds') is null
     or to_regprocedure('public.club_create_commerce_order(uuid,uuid,uuid,text,text,jsonb,text)') is null
     or to_regprocedure('public.club_create_payment_attempt(uuid,uuid,integer,text,integer,text)') is null
     or to_regprocedure('public.club_reserve_order_stock(uuid)') is null then
    raise exception 'Canonical commerce payment prerequisites are missing';
  end if;
end;
$preflight$;

create or replace function public.club_begin_stripe_commerce_split_attempt(
  p_organisation_id uuid,p_location_id uuid,p_items jsonb,p_balance_amount_minor integer,p_idempotency_key text
) returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare order_result jsonb; o public.club_orders%rowtype; a jsonb; attempt public.club_payment_attempts%rowtype; prior public.club_payment_attempts%rowtype; item record; expected integer:=0;
begin
  if auth.uid() is null or nullif(btrim(p_idempotency_key),'') is null or length(p_idempotency_key)>160
     or p_balance_amount_minor is null or p_balance_amount_minor<0
     or jsonb_typeof(p_items)<>'array' or jsonb_array_length(p_items)=0 then
    raise exception 'Stripe split payment input is invalid' using errcode='22023';
  end if;
  if not exists(select 1 from public.club_organisations where id=p_organisation_id and active and slug='madhouse-gym') then
    raise exception 'Madhouse shop is unavailable' using errcode='42501';
  end if;
  if exists(select 1 from public.club_customers c where c.organisation_id=p_organisation_id and c.user_id=auth.uid()
      and coalesce((to_jsonb(c)->>'acceptance_test')::boolean,false)) then
    raise exception 'Synthetic acceptance accounts cannot start paid purchases' using errcode='42501';
  end if;
  for item in select (value->>'product_id')::uuid product_id,(value->>'quantity')::integer quantity from jsonb_array_elements(p_items) loop
    if item.quantity is null or item.quantity<1 or item.quantity>50 or not exists(select 1 from public.club_commerce_products p
      where p.id=item.product_id and p.organisation_id=p_organisation_id and p.active
        and p.stripe_merchant_entity='madhouse_products_services' and p.stripe_product_id is not null
        and p.stripe_price_id is not null and 'online'=any(p.sales_channels)) then
      raise exception 'Every basket item needs a confirmed Products and Services Stripe route' using errcode='22023';
    end if;
    select expected+(p.sell_price_minor*item.quantity) into expected from public.club_commerce_products p
      where p.id=item.product_id and p.organisation_id=p_organisation_id;
  end loop;
  select * into prior from public.club_payment_attempts
    where organisation_id=p_organisation_id and idempotency_key=btrim(p_idempotency_key)||':stripe' for update;
  if found then
    select * into o from public.club_orders where id=prior.order_id and organisation_id=p_organisation_id for update;
    if o.id is null or o.user_id is distinct from auth.uid()
       or o.total_minor is distinct from prior.total_minor
       or prior.balance_amount_minor is distinct from p_balance_amount_minor
       or p_balance_amount_minor>=o.total_minor
       or (select coalesce(jsonb_agg(jsonb_build_object('product_id',i.product_id,'quantity',i.quantity) order by i.product_id),'[]'::jsonb)
           from public.club_order_items i where i.order_id=o.id)
          is distinct from
          (select coalesce(jsonb_agg(jsonb_build_object('product_id',(x->>'product_id')::uuid,'quantity',(x->>'quantity')::integer) order by (x->>'product_id')::uuid),'[]'::jsonb)
           from jsonb_array_elements(p_items) x) then
      raise exception 'Balance split idempotency key does not match its saved order' using errcode='23505';
    end if;
    return jsonb_build_object('order',to_jsonb(o),'attempt',to_jsonb(prior),
      'lines',(select coalesce(jsonb_agg(jsonb_build_object('product_id',p.id,'stripe_product_id',p.stripe_product_id,
        'stripe_price_id',p.stripe_price_id,'quantity',i.quantity,'unit_price_minor',i.unit_price_minor,'currency',o.currency) order by i.id),'[]'::jsonb)
        from public.club_order_items i join public.club_commerce_products p on p.id=i.product_id and p.organisation_id=i.organisation_id where i.order_id=o.id));
  end if;
  order_result:=public.club_create_commerce_order(p_organisation_id,p_location_id,null,'member_app','GBP',p_items,p_idempotency_key);
  select * into o from public.club_orders where id=(order_result->'order'->>'id')::uuid for update;
  if o.id is null or o.user_id is distinct from auth.uid() or o.status<>'pending_payment'
     or o.discount_minor<>0 or o.total_minor<>expected or p_balance_amount_minor>=o.total_minor then
    raise exception 'Balance split does not match the current payable order' using errcode='22023';
  end if;
  perform public.club_reserve_order_stock(o.id);
  a:=public.club_create_payment_attempt(p_organisation_id,o.id,p_balance_amount_minor,'card',o.total_minor-p_balance_amount_minor,p_idempotency_key||':stripe');
  select * into attempt from public.club_payment_attempts where id=(a->'attempt'->>'id')::uuid for update;
  if attempt.id is null or attempt.total_minor<>o.total_minor or attempt.balance_amount_minor<>p_balance_amount_minor
     or attempt.external_amount_minor<=0 or attempt.external_method<>'card' then
    raise exception 'Canonical Stripe payment attempt is inconsistent' using errcode='23514';
  end if;
  if attempt.stripe_merchant_entity is not null and attempt.stripe_merchant_entity<>'madhouse_products_services' then
    raise exception 'Payment attempt merchant mismatch' using errcode='23514';
  end if;
  update public.club_payment_attempts set stripe_merchant_entity='madhouse_products_services'
    where id=attempt.id returning * into attempt;
  return jsonb_build_object('order',to_jsonb(o),'attempt',to_jsonb(attempt),
    'lines',(select coalesce(jsonb_agg(jsonb_build_object('product_id',p.id,'stripe_product_id',p.stripe_product_id,
      'stripe_price_id',p.stripe_price_id,'quantity',i.quantity,'unit_price_minor',i.unit_price_minor,'currency',o.currency) order by i.id),'[]'::jsonb)
      from public.club_order_items i join public.club_commerce_products p on p.id=i.product_id and p.organisation_id=i.organisation_id where i.order_id=o.id));
end; $$;
revoke all on function public.club_begin_stripe_commerce_split_attempt(uuid,uuid,jsonb,integer,text) from public,anon;
grant execute on function public.club_begin_stripe_commerce_split_attempt(uuid,uuid,jsonb,integer,text) to authenticated;

do $postflight$
begin
  if not has_function_privilege('authenticated','public.club_begin_stripe_commerce_split_attempt(uuid,uuid,jsonb,integer,text)','execute')
     or has_function_privilege('anon','public.club_begin_stripe_commerce_split_attempt(uuid,uuid,jsonb,integer,text)','execute')
     or has_function_privilege('public','public.club_begin_stripe_commerce_split_attempt(uuid,uuid,jsonb,integer,text)','execute') then
    raise exception 'Balance split RPC privilege verification failed';
  end if;
end;
$postflight$;
commit;
