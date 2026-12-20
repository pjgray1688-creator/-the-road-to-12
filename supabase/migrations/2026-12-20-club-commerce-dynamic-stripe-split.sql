-- Use the existing Products & Services merchant for the full online catalogue.
-- Stripe price_data is authoritative for checkout totals; per-product Stripe
-- Product/Price records are optional catalogue accelerators, not a prerequisite.
-- The canonical order RPC still owns catalogue prices and promotions.
begin;
set local lock_timeout='5s';
set local statement_timeout='120s';

do $preflight$
begin
  if to_regclass('public.club_commerce_products') is null
     or to_regclass('public.club_payment_attempts') is null
     or to_regclass('public.club_balance_holds') is null
     or to_regclass('public.club_orders') is null
     or to_regclass('public.club_order_items') is null
     or to_regprocedure('public.club_begin_stripe_commerce_split_attempt(uuid,uuid,jsonb,integer,text)') is null
     or to_regprocedure('public.club_begin_staff_stripe_commerce_split_attempt(uuid,uuid,uuid,jsonb,integer,text)') is null
     or to_regprocedure('public.club_create_commerce_order(uuid,uuid,uuid,text,text,jsonb,text)') is null
     or to_regprocedure('public.club_create_payment_attempt(uuid,uuid,integer,text,integer,text)') is null
     or to_regprocedure('public.club_reserve_order_stock(uuid)') is null
     or to_regprocedure('public.club_capability_allowed(uuid,uuid,text)') is null
     or to_regprocedure('public.club_location_authorized(uuid,uuid)') is null then
    raise exception 'Commerce Stripe split prerequisites are missing';
  end if;
end;
$preflight$;

do $member_split$
declare
  v_fn text;
  v_route_old text := 'p\.stripe_merchant_entity\s*=\s*''madhouse_products_services''\s+and\s+p\.stripe_product_id\s+is\s+not\s+null\s+and\s+p\.stripe_price_id\s+is\s+not\s+null\s+and\s+''online''\s*=\s*any\s*\(\s*p\.sales_channels\s*\)';
  v_route_new text := 'p.stripe_merchant_entity=''madhouse_products_services'' and ''online''=any(p.sales_channels)';
  v_total_old text := 'o\.discount_minor\s*<>\s*0\s+or\s+o\.total_minor\s*<>\s*expected';
  v_total_new text := 'o.subtotal_minor<>expected or o.discount_minor<0 or o.discount_minor>o.subtotal_minor or o.total_minor<>o.subtotal_minor-o.discount_minor or o.total_minor<=0';
  v_lines_old text := 'jsonb_build_object\(\s*''product_id''\s*,\s*p\.id\s*,\s*''stripe_product_id''\s*,\s*p\.stripe_product_id\s*,\s*''stripe_price_id''\s*,\s*p\.stripe_price_id';
  v_lines_new text := 'jsonb_build_object(''product_id'',p.id,''product_name'',i.product_name,''stripe_product_id'',p.stripe_product_id,''stripe_price_id'',p.stripe_price_id';
  v_count integer;
begin
  v_fn:=pg_get_functiondef('public.club_begin_stripe_commerce_split_attempt(uuid,uuid,jsonb,integer,text)'::regprocedure);
  select count(*) into v_count from regexp_matches(v_fn,v_route_old,'g');
  if v_count=1 then v_fn:=regexp_replace(v_fn,v_route_old,v_route_new,'g');
  else
    select count(*) into v_count from regexp_matches(v_fn,v_route_new,'g');
    if v_count<>1 then raise exception 'Member split Stripe route does not match the reviewed function'; end if;
  end if;
  select count(*) into v_count from regexp_matches(v_fn,v_total_old,'g');
  if v_count=1 then v_fn:=regexp_replace(v_fn,v_total_old,v_total_new,'g');
  else
    select count(*) into v_count from regexp_matches(v_fn,v_total_new,'g');
    if v_count<>1 then raise exception 'Member split authoritative order check does not match the reviewed function'; end if;
  end if;
  select count(*) into v_count from regexp_matches(v_fn,v_lines_old,'g');
  if v_count=2 then v_fn:=regexp_replace(v_fn,v_lines_old,v_lines_new,'g');
  else
    select count(*) into v_count from regexp_matches(v_fn,v_lines_new,'g');
    if v_count<>2 then raise exception 'Member split line snapshots do not match the reviewed function'; end if;
  end if;
  if position('acceptance_test' in v_fn)=0
     or position('club_create_commerce_order' in v_fn)=0
     or position('club_reserve_order_stock' in v_fn)=0
     or position('p_balance_amount_minor>=o.total_minor' in v_fn)=0
     or position('idempotency_key=btrim(p_idempotency_key)||'':stripe'' for update' in v_fn)=0
     or position('stripe_merchant_entity=''madhouse_products_services''' in v_fn)=0 then
    raise exception 'Member split function security, order ownership, stock or idempotency guard differs';
  end if;
  execute v_fn;
end;
$member_split$;

do $staff_split$
declare
  v_fn text;
  v_route_old text := 'p\.stripe_merchant_entity\s*=\s*''madhouse_products_services''\s+and\s+p\.stripe_product_id\s+is\s+not\s+null\s+and\s+p\.stripe_price_id\s+is\s+not\s+null\s+and\s+''online''\s*=\s*any\s*\(\s*p\.sales_channels\s*\)';
  v_route_new text := 'p.stripe_merchant_entity=''madhouse_products_services'' and ''online''=any(p.sales_channels)';
  v_total_old text := 'v_order\.total_minor\s*<>\s*v_total\s+or\s+v_order\.status\s*<>\s*''pending_payment''\s+or\s+p_balance_minor\s*>=\s*v_total';
  v_total_new text := 'v_order.subtotal_minor<>v_total or v_order.discount_minor<0 or v_order.discount_minor>v_order.subtotal_minor or v_order.total_minor<>v_order.subtotal_minor-v_order.discount_minor or v_order.total_minor<=0 or v_order.status<>''pending_payment'' or p_balance_minor>=v_order.total_minor';
  v_attempt_old text := 'values\s*\(p_organisation_id,v_order\.id,v_customer\.user_id,''pending'',''card'',v_total,p_balance_minor,v_total-p_balance_minor,btrim\(p_idempotency_key\),''madhouse_products_services''\)';
  v_attempt_new text := 'values(p_organisation_id,v_order.id,v_customer.user_id,''pending'',''card'',v_order.total_minor,p_balance_minor,v_order.total_minor-p_balance_minor,btrim(p_idempotency_key),''madhouse_products_services'')';
  v_lines_old text := 'jsonb_build_object\(\s*''product_id''\s*,\s*p\.id\s*,\s*''stripe_product_id''\s*,\s*p\.stripe_product_id\s*,\s*''stripe_price_id''\s*,\s*p\.stripe_price_id';
  v_lines_new text := 'jsonb_build_object(''product_id'',p.id,''product_name'',i.product_name,''stripe_product_id'',p.stripe_product_id,''stripe_price_id'',p.stripe_price_id';
  v_count integer;
begin
  v_fn:=pg_get_functiondef('public.club_begin_staff_stripe_commerce_split_attempt(uuid,uuid,uuid,jsonb,integer,text)'::regprocedure);
  select count(*) into v_count from regexp_matches(v_fn,v_route_old,'g');
  if v_count=1 then v_fn:=regexp_replace(v_fn,v_route_old,v_route_new,'g');
  else
    select count(*) into v_count from regexp_matches(v_fn,v_route_new,'g');
    if v_count<>1 then raise exception 'Staff split Stripe route does not match the reviewed function'; end if;
  end if;
  select count(*) into v_count from regexp_matches(v_fn,v_total_old,'g');
  if v_count=1 then v_fn:=regexp_replace(v_fn,v_total_old,v_total_new,'g');
  else
    select count(*) into v_count from regexp_matches(v_fn,v_total_new,'g');
    if v_count<>1 then raise exception 'Staff split authoritative order check does not match the reviewed function'; end if;
  end if;
  select count(*) into v_count from regexp_matches(v_fn,v_attempt_old,'g');
  if v_count=1 then v_fn:=regexp_replace(v_fn,v_attempt_old,v_attempt_new,'g');
  else
    select count(*) into v_count from regexp_matches(v_fn,v_attempt_new,'g');
    if v_count<>1 then raise exception 'Staff split payment amount does not match the reviewed function'; end if;
  end if;
  select count(*) into v_count from regexp_matches(v_fn,v_lines_old,'g');
  if v_count=2 then v_fn:=regexp_replace(v_fn,v_lines_old,v_lines_new,'g');
  else
    select count(*) into v_count from regexp_matches(v_fn,v_lines_new,'g');
    if v_count<>2 then raise exception 'Staff split line snapshots do not match the reviewed function'; end if;
  end if;
  if position('club_capability_allowed' in v_fn)=0
     or position('club_location_authorized' in v_fn)=0
     or position('acceptance_test' in v_fn)=0
     or position('club_create_commerce_order' in v_fn)=0
     or position('club_reserve_order_stock' in v_fn)=0
     or position('p_balance_minor>=v_order.total_minor' in v_fn)=0
     or position('idempotency_key=btrim(p_idempotency_key) for update' in v_fn)=0 then
    raise exception 'Staff split authorisation, customer, stock or idempotency guard differs';
  end if;
  execute v_fn;
end;
$staff_split$;

revoke all on function public.club_begin_stripe_commerce_split_attempt(uuid,uuid,jsonb,integer,text) from public,anon;
grant execute on function public.club_begin_stripe_commerce_split_attempt(uuid,uuid,jsonb,integer,text) to authenticated;
revoke all on function public.club_begin_staff_stripe_commerce_split_attempt(uuid,uuid,uuid,jsonb,integer,text) from public,anon;
grant execute on function public.club_begin_staff_stripe_commerce_split_attempt(uuid,uuid,uuid,jsonb,integer,text) to authenticated;

do $postflight$
declare member_fn text; staff_fn text;
begin
  member_fn:=pg_get_functiondef('public.club_begin_stripe_commerce_split_attempt(uuid,uuid,jsonb,integer,text)'::regprocedure);
  staff_fn:=pg_get_functiondef('public.club_begin_staff_stripe_commerce_split_attempt(uuid,uuid,uuid,jsonb,integer,text)'::regprocedure);
  if position('stripe_product_id is not null' in member_fn)>0
     or position('stripe_price_id is not null' in member_fn)>0
     or position('discount_minor<>0' in member_fn)>0
     or position('o.subtotal_minor<>expected' in member_fn)=0
     or position('o.total_minor<>o.subtotal_minor-o.discount_minor' in member_fn)=0
     or position('product_name'',i.product_name' in member_fn)=0
     or position('p.stripe_merchant_entity=''madhouse_products_services''' in member_fn)=0
     or position('acceptance_test' in member_fn)=0
     or position('club_reserve_order_stock' in member_fn)=0
     or position('p_balance_amount_minor>=o.total_minor' in member_fn)=0
     or position('stripe_product_id is not null' in staff_fn)>0
     or position('stripe_price_id is not null' in staff_fn)>0
     or position('v_order.subtotal_minor<>v_total' in staff_fn)=0
     or position('v_order.total_minor<>v_order.subtotal_minor-v_order.discount_minor' in staff_fn)=0
     or position('product_name'',i.product_name' in staff_fn)=0
     or position('v_order.total_minor-p_balance_minor' in staff_fn)=0
     or position('p.stripe_merchant_entity=''madhouse_products_services''' in staff_fn)=0
     or position('madhouse_products_and_services' in staff_fn)>0
     or position('club_capability_allowed' in staff_fn)=0
     or position('club_location_authorized' in staff_fn)=0
     or position('acceptance_test' in staff_fn)=0
     or position('club_reserve_order_stock' in staff_fn)=0
     or position('p_balance_minor>=v_order.total_minor' in staff_fn)=0
     or not has_function_privilege('authenticated','public.club_begin_stripe_commerce_split_attempt(uuid,uuid,jsonb,integer,text)','execute')
     or has_function_privilege('anon','public.club_begin_stripe_commerce_split_attempt(uuid,uuid,jsonb,integer,text)','execute')
     or has_function_privilege('public','public.club_begin_stripe_commerce_split_attempt(uuid,uuid,jsonb,integer,text)','execute')
     or not has_function_privilege('authenticated','public.club_begin_staff_stripe_commerce_split_attempt(uuid,uuid,uuid,jsonb,integer,text)','execute')
     or has_function_privilege('anon','public.club_begin_staff_stripe_commerce_split_attempt(uuid,uuid,uuid,jsonb,integer,text)','execute')
     or has_function_privilege('public','public.club_begin_staff_stripe_commerce_split_attempt(uuid,uuid,uuid,jsonb,integer,text)','execute') then
    raise exception 'Dynamic Stripe pricing / promotion split postflight failed';
  end if;
end;
$postflight$;
commit;
