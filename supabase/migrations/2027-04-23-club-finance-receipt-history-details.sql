-- Add customer, venue, category and processor settlement detail to the
-- existing authorised finance receipt RPC without changing payment state.
begin;
set local lock_timeout='5s';

do $preflight$
declare definition text;
begin
  if to_regprocedure('public.club_list_finance_reconciliation(uuid,timestamptz,timestamptz,uuid)') is null
    or to_regclass('public.club_payments') is null
    or to_regclass('public.club_orders') is null
    or not exists(select 1 from information_schema.columns where table_schema='public' and table_name='club_payments' and column_name='processor_fee_minor')
    or not exists(select 1 from information_schema.columns where table_schema='public' and table_name='club_payments' and column_name='settlement_amount_minor') then
    raise exception 'Finance transaction detail prerequisites are missing';
  end if;
  select pg_get_functiondef('public.club_list_finance_reconciliation(uuid,timestamptz,timestamptz,uuid)'::regprocedure) into definition;
  if position('public.club_capability_allowed(p_organisation_id,auth.uid(),''finance.view'')' in definition)=0 then
    raise exception 'Finance RPC authorization changed; inspect the deployed definition';
  end if;
end;
$preflight$;

do $payment_detail_patch$
declare definition text; needle text; replacement text;
begin
  select pg_get_functiondef('public.club_list_finance_reconciliation(uuid,timestamptz,timestamptz,uuid)'::regprocedure) into definition;
  needle:=$q$'id',p.id,'order_id',p.order_id,'created_at',p.created_at,'method',p.method,
      'amount_minor',p.amount_minor,'currency',p.currency,'status',p.status,'stripe_merchant_entity',p.stripe_merchant_entity$q$;
  replacement:=$q$'id',p.id,'order_id',p.order_id,'created_at',coalesce(p.received_at,p.created_at),'recorded_at',p.created_at,'method',p.method,
      'amount_minor',p.amount_minor,'currency',p.currency,'status',p.status,'stripe_merchant_entity',p.stripe_merchant_entity,
      'processor_fee_minor',p.processor_fee_minor,'settlement_amount_minor',p.settlement_amount_minor,
      'customer_id',o.customer_id,
      'customer_name',coalesce((select nullif(btrim(c.display_name),'') from public.club_customers c where c.organisation_id=o.organisation_id and c.id=o.customer_id),
        (select nullif(btrim(profile.display_name),'') from public.profiles profile where profile.id=o.user_id)),
      'location_id',o.location_id,
      'location_name',(select venue.name from public.club_locations venue where venue.organisation_id=o.organisation_id and venue.id=o.location_id),
      'revenue_categories',(select coalesce(array_agg(distinct item.reporting_category) filter(where item.reporting_category is not null),'{}')
        from public.club_order_items item where item.organisation_id=o.organisation_id and item.order_id=o.id)$q$;
  if position(replacement in definition)=0 then
    if position(needle in definition)=0 then raise exception 'Finance payment JSON projection changed; inspect the deployed RPC'; end if;
    definition:=replace(definition,needle,replacement);
    execute definition;
  end if;
end;
$payment_detail_patch$;

do $postflight$
declare definition text;
begin
  select pg_get_functiondef('public.club_list_finance_reconciliation(uuid,timestamptz,timestamptz,uuid)'::regprocedure) into definition;
  if position('processor_fee_minor' in definition)=0 or position('settlement_amount_minor' in definition)=0
    or position('customer_name' in definition)=0 or position('location_name' in definition)=0
    or position('revenue_categories' in definition)=0
    or position('club_capability_allowed(p_organisation_id,auth.uid(),''finance.view'')' in definition)=0
    or position('club_location_authorized' in definition)=0 then
    raise exception 'Finance payment details or existing authorization did not survive';
  end if;
end;
$postflight$;

commit;
