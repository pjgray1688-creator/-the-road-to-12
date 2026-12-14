-- Finance acceptance correction: ordinary commerce defaults to Products & Services,
-- and imported GoCardless receipts use verified charge dates when status timestamps
-- are missing. This migration reads existing imported records only; it performs no import.
begin;

do $preflight$
begin
  if to_regclass('public.club_commerce_products') is null
    or to_regclass('public.club_order_items') is null
    or to_regclass('public.club_orders') is null
    or to_regclass('public.club_refunds') is null
    or to_regclass('public.club_refund_line_allocations') is null
    or to_regclass('public.club_provider_financial_transactions') is null
    or to_regclass('public.club_membership_billing_payments') is null
    or to_regclass('public.club_membership_billing_obligations') is null
    or to_regclass('public.club_membership_billing_provider_events') is null
    or to_regclass('public.club_locations') is null
    or to_regclass('public.club_organisations') is null
    or to_regclass('public.club_customers') is null
    or to_regclass('public.club_balance_accounts') is null
    or to_regclass('public.club_balance_entries') is null
    or to_regclass('public.club_membership_join_requests') is null
    or to_regclass('public.club_membership_join_provider_events') is null
    or to_regclass('public.club_products') is null
    or to_regclass('public.club_stripe_membership_events') is null
    or to_regclass('public.club_stripe_commerce_events') is null
    or to_regclass('public.club_payments') is null
    or to_regprocedure('public.club_list_finance_reconciliation(uuid,timestamptz,timestamptz,uuid)') is null
    or to_regprocedure('public.club_capability_allowed(uuid,uuid,text)') is null
    or to_regprocedure('public.club_location_authorized(uuid,uuid)') is null
    or to_regprocedure('public.club_has_active_role(uuid,text[])') is null
    or to_regprocedure('public.club_list_finance_commerce_category_report_secure(uuid,timestamptz,timestamptz,uuid)') is null
    or to_regprocedure('public.club_list_finance_madhouse_balance_secure(uuid,timestamptz,timestamptz)') is null
    or to_regprocedure('public.club_list_gocardless_finance_transactions(uuid,timestamptz,timestamptz,integer)') is null then
    raise exception 'Finance acceptance prerequisites are missing';
  end if;
  if exists(select 1 from (values
    ('club_commerce_products','id'),('club_commerce_products','organisation_id'),('club_commerce_products','reporting_category'),('club_commerce_products','category'),
    ('club_order_items','id'),('club_order_items','organisation_id'),('club_order_items','order_id'),('club_order_items','product_id'),('club_order_items','product_name'),('club_order_items','quantity'),('club_order_items','reporting_category'),('club_order_items','line_total_minor'),('club_order_items','created_at'),
    ('club_orders','id'),('club_orders','organisation_id'),('club_orders','location_id'),('club_orders','subtotal_minor'),('club_orders','total_minor'),('club_orders','created_at'),('club_orders','currency'),('club_orders','status'),
    ('club_refunds','id'),('club_refunds','organisation_id'),('club_refunds','order_id'),('club_refunds','amount_minor'),('club_refunds','created_at'),
    ('club_refund_line_allocations','refund_id'),('club_refund_line_allocations','organisation_id'),('club_refund_line_allocations','order_item_id'),('club_refund_line_allocations','amount_minor'),
    ('club_locations','id'),('club_locations','organisation_id'),('club_locations','active'),('club_organisations','id'),('club_organisations','slug'),('club_organisations','active'),('club_customers','id'),('club_customers','organisation_id'),('club_customers','display_name'),
    ('club_provider_financial_transactions','id'),('club_provider_financial_transactions','organisation_id'),('club_provider_financial_transactions','provider_type'),('club_provider_financial_transactions','provider_account_key'),('club_provider_financial_transactions','provider_transaction_reference'),('club_provider_financial_transactions','provider_customer_reference'),('club_provider_financial_transactions','provider_mandate_reference'),('club_provider_financial_transactions','provider_status'),('club_provider_financial_transactions','amount_minor'),('club_provider_financial_transactions','currency'),('club_provider_financial_transactions','charge_date'),('club_provider_financial_transactions','provider_created_at'),('club_provider_financial_transactions','provider_status_updated_at'),('club_provider_financial_transactions','r12_duplicate'),('club_provider_financial_transactions','imported_at'),('club_provider_financial_transactions','reconciliation_state'),('club_provider_financial_transactions','arrangement_id'),('club_provider_financial_transactions','membership_id'),('club_provider_financial_transactions','customer_id'),('club_provider_financial_transactions','event_kind'),('club_provider_financial_transactions','payment_intent_reference'),('club_provider_financial_transactions','charge_reference'),('club_provider_financial_transactions','invoice_reference'),('club_provider_financial_transactions','gross_minor'),('club_provider_financial_transactions','fee_minor'),('club_provider_financial_transactions','net_minor'),('club_provider_financial_transactions','settlement_status'),('club_provider_financial_transactions','settlement_created_at'),('club_provider_financial_transactions','payout_reference'),
    ('club_membership_billing_payments','id'),('club_membership_billing_payments','organisation_id'),('club_membership_billing_payments','obligation_id'),('club_membership_billing_payments','provider_reference'),('club_membership_billing_payments','amount_minor'),('club_membership_billing_payments','currency'),('club_membership_billing_payments','occurred_at'),
    ('club_membership_billing_obligations','id'),('club_membership_billing_obligations','organisation_id'),('club_membership_billing_obligations','provider_type'),('club_membership_billing_obligations','frequency'),('club_membership_billing_obligations','membership_id'),
    ('club_membership_billing_provider_events','organisation_id'),('club_membership_billing_provider_events','provider_type'),('club_membership_billing_provider_events','provider_reference'),
    ('club_membership_join_requests','id'),('club_membership_join_requests','organisation_id'),('club_membership_join_requests','stripe_payment_intent_id'),('club_membership_join_requests','stripe_latest_invoice_id'),('club_membership_join_requests','joining_fee_minor'),('club_membership_join_requests','upfront_amount_minor'),('club_membership_join_requests','product_id'),('club_membership_join_requests','checkout_kind'),('club_membership_join_requests','fixed_term_value_snapshot'),('club_membership_join_requests','fixed_term_unit_snapshot'),
    ('club_membership_join_provider_events','organisation_id'),('club_membership_join_provider_events','join_request_id'),('club_membership_join_provider_events','provider_type'),('club_membership_join_provider_events','event_type'),('club_membership_join_provider_events','amount_minor'),('club_membership_join_provider_events','provider_reference'),('club_membership_join_provider_events','occurred_at'),
    ('club_products','id'),('club_products','organisation_id'),('club_products','kind'),('club_products','billing'),('club_products','currency'),('club_products','duration_days'),('club_products','fixed_term_value'),('club_products','fixed_term_unit'),
    ('club_stripe_membership_events','organisation_id'),('club_stripe_membership_events','join_request_id'),('club_stripe_membership_events','charge_id'),('club_stripe_membership_events','event_type'),('club_stripe_membership_events','amount_minor'),('club_stripe_membership_events','currency'),('club_stripe_membership_events','provider_occurred_at'),
    ('club_stripe_commerce_events','organisation_id'),('club_stripe_commerce_events','merchant_entity'),('club_stripe_commerce_events','payment_intent_id'),('club_stripe_commerce_events','order_id'),
    ('club_payments','organisation_id'),('club_payments','external_reference')
    ,('club_balance_entries','id'),('club_balance_entries','organisation_id'),('club_balance_entries','account_id'),('club_balance_entries','entry_type'),('club_balance_entries','amount_delta_minor'),('club_balance_entries','created_at')
    ,('club_balance_accounts','id'),('club_balance_accounts','organisation_id'),('club_balance_accounts','currency')
  ) required(table_name,column_name) where not exists(select 1 from information_schema.columns c
    where c.table_schema='public' and c.table_name=required.table_name and c.column_name=required.column_name)) then
    raise exception 'Finance acceptance source columns are incomplete';
  end if;
end;
$preflight$;

-- Keep transaction history and CSV categories aligned with the headline report.
create or replace function public.club_list_finance_reconciliation(
  p_organisation_id uuid,p_from timestamptz,p_to timestamptz,p_location_id uuid default null
) returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public as $$
begin
  if auth.uid() is null or not public.club_capability_allowed(p_organisation_id,auth.uid(),'finance.view') then
    raise exception 'Finance access is not permitted' using errcode='42501';
  end if;
  if p_from is null or p_to is null or p_from>p_to or p_to-p_from>interval '367 days' then
    raise exception 'Finance date range is invalid' using errcode='22023';
  end if;
  if p_location_id is not null and (not exists(select 1 from public.club_locations l where l.id=p_location_id and l.organisation_id=p_organisation_id and l.active)
      or not (public.club_location_authorized(p_organisation_id,p_location_id) or public.club_has_active_role(p_organisation_id,array['owner','gym_admin']))) then
    raise exception 'Location is outside authorised finance scope' using errcode='42501';
  end if;
  return jsonb_build_object(
    'orders',(select coalesce(jsonb_agg(jsonb_build_object(
      'id',o.id,'created_at',o.created_at,'location_id',o.location_id,'status',o.status,
      'subtotal_minor',o.subtotal_minor,'discount_minor',o.discount_minor,'total_minor',o.total_minor,
      'currency',o.currency,'channel',o.channel,
      'club_order_items',(select coalesce(jsonb_agg(jsonb_build_object('product_name',i.product_name,'quantity',i.quantity,
        'reporting_category',case when lower(coalesce(cp.category,'')) in ('day_pass','gym_day_pass') then 'franchise_day_pass'
          when lower(coalesce(cp.category,'')) in ('week_pass','gym_week_pass') then 'franchise_week_pass'
          when lower(coalesce(cp.category,'')) in ('membership','gym_membership') then 'franchise_membership_unclassified'
          when lower(coalesce(cp.category,'')) in ('glow_zone','glow_zone_service') then 'glow_zone'
          when coalesce(nullif(i.reporting_category,''),'uncategorized')='uncategorized' then 'other_products_services'
          else i.reporting_category end) order by i.created_at),'[]'::jsonb)
        from public.club_order_items i left join public.club_commerce_products cp on cp.id=i.product_id and cp.organisation_id=i.organisation_id
        where i.order_id=o.id and i.organisation_id=o.organisation_id)
    ) order by o.created_at desc),'[]'::jsonb)
      from public.club_orders o where o.organisation_id=p_organisation_id and o.created_at between p_from and p_to
        and (p_location_id is null or o.location_id=p_location_id)
        and (public.club_location_authorized(p_organisation_id,o.location_id) or public.club_has_active_role(p_organisation_id,array['owner','gym_admin']))),
    'payments',(select coalesce(jsonb_agg(jsonb_build_object(
      'id',p.id,'order_id',p.order_id,'created_at',p.created_at,'method',p.method,
      'amount_minor',p.amount_minor,'currency',p.currency,'status',p.status,'stripe_merchant_entity',p.stripe_merchant_entity
    ) order by p.created_at),'[]'::jsonb)
      from public.club_payments p join public.club_orders o on o.id=p.order_id and o.organisation_id=p.organisation_id
      where p.organisation_id=p_organisation_id and p.created_at between p_from and p_to
        and (p_location_id is null or o.location_id=p_location_id)
        and (public.club_location_authorized(p_organisation_id,o.location_id) or public.club_has_active_role(p_organisation_id,array['owner','gym_admin']))),
    'refunds',(select coalesce(jsonb_agg(jsonb_build_object('amount_minor',r.amount_minor,'order_id',r.order_id,'created_at',r.created_at,'currency',o.currency,
      'category_allocations',(select coalesce(jsonb_agg(jsonb_build_object('category',a.category,'amount_minor',a.amount_minor)),'[]'::jsonb) from (
        select case when lower(coalesce(cp.category,'')) in ('day_pass','gym_day_pass') then 'franchise_day_pass'
          when lower(coalesce(cp.category,'')) in ('week_pass','gym_week_pass') then 'franchise_week_pass'
          when lower(coalesce(cp.category,'')) in ('membership','gym_membership') then 'franchise_membership_unclassified'
          when lower(coalesce(cp.category,'')) in ('glow_zone','glow_zone_service') then 'glow_zone'
          when coalesce(nullif(i.reporting_category,''),'uncategorized')='uncategorized' then 'other_products_services'
          else i.reporting_category end category,sum(a.amount_minor)::bigint amount_minor
        from public.club_refund_line_allocations a join public.club_order_items i on i.id=a.order_item_id and i.organisation_id=a.organisation_id
        left join public.club_commerce_products cp on cp.id=i.product_id and cp.organisation_id=i.organisation_id
        where a.refund_id=r.id and a.organisation_id=r.organisation_id group by 1) a),
      'unallocated_minor',greatest(0,r.amount_minor-coalesce((select sum(a.amount_minor) from public.club_refund_line_allocations a where a.refund_id=r.id and a.organisation_id=r.organisation_id),0))) order by r.created_at),'[]'::jsonb)
      from public.club_refunds r join public.club_orders o on o.id=r.order_id and o.organisation_id=r.organisation_id
      where r.organisation_id=p_organisation_id and r.created_at between p_from and p_to
        and (p_location_id is null or o.location_id=p_location_id)
        and (public.club_location_authorized(p_organisation_id,o.location_id) or public.club_has_active_role(p_organisation_id,array['owner','gym_admin']))));
end;
$$;
revoke all on function public.club_list_finance_reconciliation(uuid,timestamptz,timestamptz,uuid) from public,anon,authenticated;
grant execute on function public.club_list_finance_reconciliation(uuid,timestamptz,timestamptz,uuid) to authenticated;

-- An ordinary shop order remains Products & Services even when its detailed
-- catalogue category was never set. Membership products are not commerce lines.
alter table public.club_commerce_products alter column reporting_category set default 'other_products_services';

create or replace function public.club_snapshot_commerce_reporting_category()
returns trigger language plpgsql security definer set search_path=pg_catalog,public as $$
declare product_category text;
begin
  if new.reporting_category is null or new.reporting_category='uncategorized' then
    select p.reporting_category into product_category from public.club_commerce_products p
      where p.id=new.product_id and p.organisation_id=new.organisation_id;
    new.reporting_category:=case when product_category is null or product_category='uncategorized'
      then 'other_products_services' else product_category end;
  end if;
  return new;
end;
$$;
revoke all on function public.club_snapshot_commerce_reporting_category() from public,anon,authenticated;
drop trigger if exists club_order_item_reporting_category_snapshot on public.club_order_items;
create trigger club_order_item_reporting_category_snapshot before insert on public.club_order_items
for each row execute function public.club_snapshot_commerce_reporting_category();

create or replace function public.club_list_finance_commerce_category_report_secure(
  p_organisation_id uuid,p_from timestamptz,p_to timestamptz,p_location_id uuid default null
) returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public as $$
declare v_rows jsonb; v_unallocated_minor bigint; v_unallocated_count bigint; v_excluded_non_gbp bigint;
begin
  if auth.uid() is null or not public.club_capability_allowed(p_organisation_id,auth.uid(),'finance.view') then
    raise exception 'Finance category report access is not permitted' using errcode='42501';
  end if;
  if p_from is null or p_to is null or p_from>p_to or p_to-p_from>interval '367 days' then
    raise exception 'Finance report period is invalid' using errcode='22023';
  end if;
  if p_location_id is not null and (not exists(select 1 from public.club_locations l where l.id=p_location_id and l.organisation_id=p_organisation_id and l.active)
    or not (public.club_location_authorized(p_organisation_id,p_location_id) or public.club_has_active_role(p_organisation_id,array['owner','gym_admin']))) then
    raise exception 'Finance location is outside authorised scope' using errcode='42501';
  end if;
  select count(*) into v_excluded_non_gbp from public.club_orders o where o.organisation_id=p_organisation_id
    and o.created_at>=p_from and o.created_at<=p_to and o.status in ('paid','fulfilled','refunded') and o.currency<>'GBP'
    and (p_location_id is null or o.location_id=p_location_id)
    and (public.club_location_authorized(p_organisation_id,o.location_id) or public.club_has_active_role(p_organisation_id,array['gym_admin','owner']));
  select coalesce(sum(greatest(0,r.amount_minor-coalesce(a.allocated_minor,0))),0),
    count(*) filter(where r.amount_minor>coalesce(a.allocated_minor,0))
    into v_unallocated_minor,v_unallocated_count
    from public.club_refunds r join public.club_orders o on o.id=r.order_id and o.organisation_id=r.organisation_id
    left join lateral(select sum(x.amount_minor)::bigint allocated_minor from public.club_refund_line_allocations x
      where x.refund_id=r.id and x.organisation_id=r.organisation_id) a on true
    where r.organisation_id=p_organisation_id and r.created_at>=p_from and r.created_at<=p_to and o.currency='GBP'
      and (p_location_id is null or o.location_id=p_location_id)
      and (public.club_location_authorized(p_organisation_id,o.location_id) or public.club_has_active_role(p_organisation_id,array['gym_admin','owner']));
  with eligible_orders as (
    select o.id,o.organisation_id,o.location_id,o.subtotal_minor,o.total_minor
    from public.club_orders o where o.organisation_id=p_organisation_id and o.created_at>=p_from and o.created_at<=p_to
      and o.status in ('paid','fulfilled','refunded') and o.currency='GBP'
      and (p_location_id is null or o.location_id=p_location_id)
      and (public.club_location_authorized(p_organisation_id,o.location_id) or public.club_has_active_role(p_organisation_id,array['gym_admin','owner']))
  ), line_values as (
    select i.id item_id,i.organisation_id,i.order_id,
      case when lower(coalesce(cp.category,'')) in ('day_pass','gym_day_pass') then 'franchise_day_pass'
        when lower(coalesce(cp.category,'')) in ('week_pass','gym_week_pass') then 'franchise_week_pass'
        when lower(coalesce(cp.category,'')) in ('membership','gym_membership') then 'franchise_membership_unclassified'
        when lower(coalesce(cp.category,'')) in ('glow_zone','glow_zone_service') then 'glow_zone'
        when coalesce(nullif(i.reporting_category,''),'uncategorized')='uncategorized'
        then 'other_products_services' else i.reporting_category end category,
      case when o.subtotal_minor=0 then 0 else floor(i.line_total_minor::numeric*o.total_minor/o.subtotal_minor)::integer end allocated_minor,
      o.total_minor,row_number() over(partition by o.id order by i.created_at,i.id) line_no,
      count(*) over(partition by o.id) line_count,
      sum(case when o.subtotal_minor=0 then 0 else floor(i.line_total_minor::numeric*o.total_minor/o.subtotal_minor)::integer end) over(partition by o.id) allocated_sum
    from eligible_orders o join public.club_order_items i on i.order_id=o.id and i.organisation_id=o.organisation_id
      left join public.club_commerce_products cp on cp.id=i.product_id and cp.organisation_id=i.organisation_id
  ), category_sales as (
    select category,sum(allocated_minor+case when line_no=line_count then total_minor-allocated_sum else 0 end)::bigint sales_minor
    from line_values group by category
  ), category_refunds as (
    select case when lower(coalesce(cp.category,'')) in ('day_pass','gym_day_pass') then 'franchise_day_pass'
      when lower(coalesce(cp.category,'')) in ('week_pass','gym_week_pass') then 'franchise_week_pass'
      when lower(coalesce(cp.category,'')) in ('membership','gym_membership') then 'franchise_membership_unclassified'
      when lower(coalesce(cp.category,'')) in ('glow_zone','glow_zone_service') then 'glow_zone'
      when coalesce(nullif(i.reporting_category,''),'uncategorized')='uncategorized'
      then 'other_products_services' else i.reporting_category end category,sum(a.amount_minor)::bigint refund_minor
    from public.club_refund_line_allocations a
    join public.club_refunds r on r.id=a.refund_id and r.organisation_id=a.organisation_id
    join public.club_order_items i on i.id=a.order_item_id and i.organisation_id=a.organisation_id
    left join public.club_commerce_products cp on cp.id=i.product_id and cp.organisation_id=i.organisation_id
    join public.club_orders o on o.id=r.order_id and o.organisation_id=r.organisation_id
    where r.organisation_id=p_organisation_id and r.created_at>=p_from and r.created_at<=p_to and o.currency='GBP'
      and (p_location_id is null or o.location_id=p_location_id)
      and (public.club_location_authorized(p_organisation_id,o.location_id) or public.club_has_active_role(p_organisation_id,array['gym_admin','owner']))
    group by 1
  ), categories as (select category from category_sales union select category from category_refunds)
  select coalesce(jsonb_agg(jsonb_build_object('category',c.category,'sales_minor',coalesce(s.sales_minor,0),
    'refund_minor',coalesce(r.refund_minor,0),'net_minor',coalesce(s.sales_minor,0)-coalesce(r.refund_minor,0)) order by c.category),'[]'::jsonb)
  into v_rows from categories c left join category_sales s using(category) left join category_refunds r using(category);
  return jsonb_build_object('from',p_from,'to',p_to,'location_id',p_location_id,'currency','GBP',
    'basis','confirmed order sales by order creation date; line refunds by refund date',
    'uncategorized_policy','Confirmed ordinary commerce lines without a detailed category are included in Other products & Services; membership and pass checkouts are reported from their membership records.',
    'categories',v_rows,'unallocated_refunds_minor',v_unallocated_minor,'unallocated_refunds_count',v_unallocated_count,
    'excluded_non_gbp_orders',v_excluded_non_gbp);
end;
$$;
alter function public.club_list_finance_commerce_category_report_secure(uuid,timestamptz,timestamptz,uuid) owner to postgres;
revoke all on function public.club_list_finance_commerce_category_report_secure(uuid,timestamptz,timestamptz,uuid) from public,anon,authenticated;
grant execute on function public.club_list_finance_commerce_category_report_secure(uuid,timestamptz,timestamptz,uuid) to authenticated;

-- GoCardless paid-out records use the recorded provider status timestamp where
-- present and otherwise the provider's verified charge_date. Import/create date
-- is never represented as a payment date. Exact payment references deduplicate
-- imported rows against R12's membership payment/event ledger.
create or replace function public.club_list_gocardless_finance_transactions(
  p_organisation_id uuid,p_from timestamptz,p_to timestamptz,p_limit integer default 500
) returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public as $$
declare result jsonb; window_from timestamptz; window_to timestamptz;
begin
  if auth.uid() is null or not public.club_capability_allowed(p_organisation_id,auth.uid(),'finance.view')
    or p_from is null or p_to<=p_from or p_to-p_from>interval '367 days' or p_limit<1 or p_limit>3000 then
    raise exception 'GoCardless finance transaction access is not permitted' using errcode='42501';
  end if;
  if not exists(select 1 from public.club_organisations where id=p_organisation_id and active and lower(slug)='madhouse-gym') then
    raise exception 'Provider finance report is not configured for this organisation' using errcode='42501';
  end if;
  window_from:=p_from;
  window_to:=p_to;
  with base as (
    select t.*,(coalesce(t.r12_duplicate,false) or exists(
      select 1 from public.club_membership_billing_payments bp
      where bp.organisation_id=t.organisation_id and bp.provider_reference=t.provider_transaction_reference
      union all
      select 1 from public.club_membership_billing_provider_events e
      where e.organisation_id=t.organisation_id and e.provider_type='gocardless'
        and e.provider_reference=t.provider_transaction_reference
    )) as duplicate_with_r12,
    case when t.provider_status='paid_out'
      then coalesce(t.provider_status_updated_at,t.charge_date::timestamp at time zone 'Europe/London')
      when t.provider_status in ('refunded','partially_refunded','charged_back')
      then coalesce(t.provider_status_updated_at,t.charge_date::timestamp at time zone 'Europe/London')
      when t.charge_date is not null then t.charge_date::timestamp at time zone 'Europe/London'
      else t.charge_date::timestamp at time zone 'Europe/London' end as report_at
    from public.club_provider_financial_transactions t
    where t.organisation_id=p_organisation_id and t.provider_type='gocardless'
  ), in_period as (select * from base where report_at>=window_from and report_at<window_to)
  select jsonb_build_object(
    'period_basis','Provider-paid amounts use status update date where recorded, otherwise the verified charge date; other statuses use verified charge date. Records without these dates are excluded from dated totals and counted separately. Imported duplicates are excluded from income. Provider-paid status does not verify bank settlement.',
    'counts_by_status',coalesce((select jsonb_agg(jsonb_build_object('status',x.provider_status,'count',x.record_count,
      'amount_minor',x.amount_minor,'currency',x.currency,'r12_duplicate',x.duplicate_with_r12)
      order by x.provider_status,x.currency,x.duplicate_with_r12)
      from (select provider_status,currency,duplicate_with_r12,count(*)::integer record_count,sum(amount_minor)::bigint amount_minor
        from in_period group by provider_status,currency,duplicate_with_r12) x),'[]'::jsonb),
    'provider_paid_out_minor',coalesce((select sum(amount_minor)::bigint from in_period
      where provider_status='paid_out' and currency='GBP' and not duplicate_with_r12
        and reconciliation_state='matched' and (membership_id is not null or arrangement_id is not null)),0),
    'provider_paid_out_unclassified_minor',coalesce((select sum(amount_minor)::bigint from in_period
      where provider_status='paid_out' and currency='GBP' and not duplicate_with_r12
        and (reconciliation_state<>'matched' or (membership_id is null and arrangement_id is null))),0),
    'provider_refunds_minor',coalesce((select sum(amount_minor)::bigint from in_period
      where provider_status in ('refunded','partially_refunded','charged_back') and currency='GBP' and not duplicate_with_r12),0),
    'r12_membership_paid_minor',coalesce((select sum(bp.amount_minor)::bigint
      from public.club_membership_billing_payments bp
      join public.club_membership_billing_obligations ob on ob.id=bp.obligation_id and ob.organisation_id=bp.organisation_id
      where bp.organisation_id=p_organisation_id and ob.provider_type='gocardless' and bp.currency='GBP'
        and bp.occurred_at>=window_from and bp.occurred_at<window_to),0),
    'r12_membership_paid_count',(select count(*) from public.club_membership_billing_payments bp
      join public.club_membership_billing_obligations ob on ob.id=bp.obligation_id and ob.organisation_id=bp.organisation_id
      where bp.organisation_id=p_organisation_id and ob.provider_type='gocardless' and bp.currency='GBP'
        and bp.occurred_at>=window_from and bp.occurred_at<window_to),
    'provider_paid_out_undated_count',(select count(*) from base where provider_status='paid_out'
      and provider_status_updated_at is null and charge_date is null),
    'undated_provider_record_count',(select count(*) from base where report_at is null),
    'duplicate_count',(select count(*) from in_period where duplicate_with_r12),
    'matched_count',(select count(*) from in_period where reconciliation_state='matched' and not duplicate_with_r12),
    'unallocated_count',(select count(*) from in_period where reconciliation_state<>'matched' and not duplicate_with_r12),
    'total_count',(select count(*) from in_period),
    'transactions',coalesce((select jsonb_agg(to_jsonb(q) order by q.report_at desc)
      from (select t.id,t.provider_account_key,t.provider_transaction_reference,t.provider_customer_reference,
        t.provider_mandate_reference,t.provider_status,t.amount_minor,t.currency,t.charge_date,t.provider_created_at,
        t.provider_status_updated_at,t.arrangement_id,t.membership_id,t.customer_id,t.reconciliation_state,
        t.imported_at,t.report_at,t.duplicate_with_r12 as r12_duplicate,c.display_name as member_name
        from in_period t left join public.club_customers c on c.id=t.customer_id and c.organisation_id=t.organisation_id
        order by t.report_at desc limit p_limit) q),'[]'::jsonb)
  ) into result;
  return result;
end;
$$;
alter function public.club_list_gocardless_finance_transactions(uuid,timestamptz,timestamptz,integer) owner to postgres;
revoke all on function public.club_list_gocardless_finance_transactions(uuid,timestamptz,timestamptz,integer) from public,anon;
grant execute on function public.club_list_gocardless_finance_transactions(uuid,timestamptz,timestamptz,integer) to authenticated;

-- Classify imported Stripe charges from linked membership requests, payment
-- records and shop-order evidence. The Products & Services merchant account by
-- itself never turns an ambiguous historical payment into retail revenue.
create or replace function public.club_list_stripe_finance_transactions(
  p_organisation_id uuid,p_from timestamptz,p_to timestamptz,p_limit integer default 3000
) returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public as $$
declare result jsonb;
begin
  if auth.uid() is null or not public.club_capability_allowed(p_organisation_id,auth.uid(),'finance.view')
    or p_from is null or p_to<=p_from or p_to-p_from>interval '367 days' or p_limit<1 or p_limit>3000 then
    raise exception 'Stripe finance transaction access is not permitted' using errcode='42501';
  end if;
  if not exists(select 1 from public.club_organisations where id=p_organisation_id and active and lower(slug)='madhouse-gym') then
    raise exception 'Provider finance report is not configured for this organisation' using errcode='42501';
  end if;
  with selected as (
    select t.* from public.club_provider_financial_transactions t
    where t.organisation_id=p_organisation_id and t.provider_type='stripe'
      and t.provider_created_at>=p_from and t.provider_created_at<p_to
  ), enriched as (
    select t.*,
      case
        when t.event_kind='refund' and (join_link.id is not null or billing_link.id is not null) then 'franchise_refund_unallocated'
        when join_link.id is not null and (join_link.checkout_kind='day_pass' or join_link.duration_days=1) then 'franchise_day_pass'
        when join_link.id is not null and (join_link.checkout_kind='week_pass' or join_link.duration_days=7) then 'franchise_week_pass'
        when join_link.id is not null and join_link.checkout_kind='monthly_recurring' then 'franchise_monthly_membership'
        when join_link.id is not null and join_link.checkout_kind='annual_one_off' then 'franchise_annual_membership'
        when join_link.id is not null and join_link.billing='recurring' then 'franchise_monthly_membership'
        when join_link.id is not null and (join_link.duration_days>=365 or (join_link.fixed_term_value>=12 and join_link.fixed_term_unit='month') or (join_link.fixed_term_value>=52 and join_link.fixed_term_unit='week') or (join_link.fixed_term_value>=365 and join_link.fixed_term_unit='day')) then 'franchise_annual_membership'
        when join_link.id is not null then 'franchise_membership_unclassified'
        when billing_link.id is not null and billing_link.frequency='annual' then 'franchise_annual_membership'
        when billing_link.id is not null and billing_link.frequency='monthly' then 'franchise_monthly_membership'
        when billing_link.id is not null then 'franchise_membership_unclassified'
        when commerce_link.order_id is not null or exists(select 1 from public.club_payments p
          where p.organisation_id=t.organisation_id and p.external_reference in
            (t.provider_transaction_reference,t.payment_intent_reference,t.charge_reference)) then 'commerce_duplicate'
        when coalesce(t.r12_duplicate,false) then 'commerce_duplicate'
        when t.provider_account_key='madhouse_franchise' then 'franchise_unclassified'
        else 'unclassified'
      end as finance_category,
      case when join_link.id is not null and t.event_kind='payment' and t.provider_status='succeeded'
          and t.payment_intent_reference=join_link.stripe_payment_intent_id
          and coalesce(t.gross_minor,t.amount_minor)>=join_link.joining_fee_minor
        then join_link.joining_fee_minor else 0 end as finance_joining_fee_minor,
      case when t.event_kind in ('payment','refund') and t.provider_status='succeeded'
        and (join_link.id is not null or billing_link.id is not null)
        then coalesce(t.gross_minor,case when t.event_kind='refund' then -t.amount_minor else t.amount_minor end)
          - case when join_link.id is not null and t.event_kind='payment'
              and t.payment_intent_reference=join_link.stripe_payment_intent_id
              and coalesce(t.gross_minor,t.amount_minor)>=join_link.joining_fee_minor
            then join_link.joining_fee_minor else 0 end
        else 0 end as finance_income_minor,
      exists(select 1 from public.club_payments p where p.organisation_id=t.organisation_id
        and p.external_reference in (t.provider_transaction_reference,t.payment_intent_reference,t.charge_reference))
        or commerce_link.order_id is not null as has_commerce_duplicate,
      join_link.id is not null and (
        (t.event_kind='payment' and exists(select 1 from public.club_membership_join_provider_events je
          where je.organisation_id=t.organisation_id and je.join_request_id=join_link.id and je.provider_type='stripe'
            and je.event_type='upfront_confirmed'))
        or (t.event_kind='refund' and exists(select 1 from public.club_stripe_membership_events se
          where se.organisation_id=t.organisation_id and se.join_request_id=join_link.id and se.event_type='charge_refunded'
            and se.charge_id=t.charge_reference))
      ) as has_r12_join_receipt,
      billing_link.id is not null as has_r12_billing_receipt
    from selected t
    left join lateral (
      select j.id,j.stripe_payment_intent_id,j.joining_fee_minor,j.upfront_amount_minor,j.checkout_kind,
        j.fixed_term_value_snapshot fixed_term_value,j.fixed_term_unit_snapshot fixed_term_unit,
        p.kind,p.duration_days,p.billing
      from public.club_membership_join_requests j
      join public.club_products p on p.id=j.product_id and p.organisation_id=j.organisation_id and p.kind='membership'
      where j.organisation_id=t.organisation_id and (
        (t.payment_intent_reference is not null and t.payment_intent_reference=j.stripe_payment_intent_id)
        or (t.invoice_reference is not null and t.invoice_reference=j.stripe_latest_invoice_id)
        or (t.charge_reference is not null and exists(select 1 from public.club_stripe_membership_events e
          where e.organisation_id=j.organisation_id and e.join_request_id=j.id and e.charge_id=t.charge_reference))
      ) order by case when t.payment_intent_reference=j.stripe_payment_intent_id then 0 else 1 end limit 1
    ) join_link on true
    left join lateral (
      select bp.id,ob.frequency from public.club_membership_billing_payments bp
      join public.club_membership_billing_obligations ob on ob.id=bp.obligation_id and ob.organisation_id=bp.organisation_id
      where bp.organisation_id=t.organisation_id and ob.provider_type='stripe'
        and bp.provider_reference in (t.provider_transaction_reference,t.invoice_reference,t.charge_reference,t.payment_intent_reference)
      limit 1
    ) billing_link on true
    left join lateral (
      select e.order_id from public.club_stripe_commerce_events e
      where e.organisation_id=t.organisation_id and e.merchant_entity=t.provider_account_key
        and t.payment_intent_reference is not null and e.payment_intent_id=t.payment_intent_reference
      limit 1
    ) commerce_link on true
  ), categorized as (
    select e.*,
      e.finance_income_minor<>0 as income_eligible,
      coalesce(e.r12_duplicate,false) or e.has_commerce_duplicate or e.has_r12_join_receipt or e.has_r12_billing_receipt as source_duplicate
    from enriched e
  ), r12_stripe_billing_payments as (
    select bp.amount_minor,bp.currency,ob.frequency,
      case when ob.frequency='annual' then 'franchise_annual_membership'
        when ob.frequency='monthly' then 'franchise_monthly_membership'
        else 'franchise_membership_unclassified' end finance_category
    from public.club_membership_billing_payments bp
    join public.club_membership_billing_obligations ob on ob.id=bp.obligation_id and ob.organisation_id=bp.organisation_id
    where bp.organisation_id=p_organisation_id and ob.provider_type='stripe' and bp.occurred_at>=p_from and bp.occurred_at<p_to
  ), r12_join_events as (
    select distinct on (e.organisation_id,e.join_request_id) e.organisation_id,e.join_request_id,e.provider_reference,
      e.amount_minor,j.joining_fee_minor,j.checkout_kind,p.currency,p.duration_days,p.billing,
      j.fixed_term_value_snapshot fixed_term_value,j.fixed_term_unit_snapshot fixed_term_unit,e.occurred_at,
      case when j.checkout_kind='day_pass' or p.duration_days=1 then 'franchise_day_pass'
        when j.checkout_kind='week_pass' or p.duration_days=7 then 'franchise_week_pass'
        when j.checkout_kind='monthly_recurring' then 'franchise_monthly_membership'
        when j.checkout_kind='annual_one_off' then 'franchise_annual_membership'
        when p.billing='recurring' then 'franchise_monthly_membership'
        when p.duration_days>=365 or (j.fixed_term_value_snapshot>=12 and j.fixed_term_unit_snapshot='month')
          or (j.fixed_term_value_snapshot>=52 and j.fixed_term_unit_snapshot='week')
          or (j.fixed_term_value_snapshot>=365 and j.fixed_term_unit_snapshot='day') then 'franchise_annual_membership'
        else 'franchise_membership_unclassified' end finance_category
    from public.club_membership_join_provider_events e
    join public.club_membership_join_requests j on j.id=e.join_request_id and j.organisation_id=e.organisation_id
    join public.club_products p on p.id=j.product_id and p.organisation_id=j.organisation_id and p.kind='membership'
    where e.organisation_id=p_organisation_id and e.provider_type='stripe' and e.event_type='upfront_confirmed'
      and e.amount_minor>0 and e.occurred_at>=p_from and e.occurred_at<p_to
    order by e.organisation_id,e.join_request_id,e.occurred_at,e.id
  ), r12_join_refunds as (
    select distinct on (e.organisation_id,e.charge_id) e.organisation_id,e.charge_id,e.amount_minor,e.currency,e.provider_occurred_at
    from public.club_stripe_membership_events e
    where e.organisation_id=p_organisation_id and e.event_type='charge_refunded' and e.amount_minor>0
      and e.currency='GBP' and e.provider_occurred_at>=p_from and e.provider_occurred_at<p_to
    order by e.organisation_id,e.charge_id,e.provider_occurred_at desc,e.id desc
  )
  select jsonb_build_object(
    'total_count',(select count(*) from categorized),
    'undated_count',(select count(*) from public.club_provider_financial_transactions
      where organisation_id=p_organisation_id and provider_type='stripe' and provider_created_at is null),
    'duplicate_count',(select count(*) from categorized where source_duplicate),
    'duplicate_excluded_minor',coalesce((select sum(greatest(coalesce(gross_minor,amount_minor),0))::bigint
      from categorized where source_duplicate and event_kind='payment' and provider_status='succeeded' and currency='GBP'),0),
    'counts_by_status',coalesce((select jsonb_agg(jsonb_build_object('status',x.provider_status,'event_kind',x.event_kind,
      'provider_account_key',x.provider_account_key,'count',x.record_count,'amount_minor',x.amount_minor,
      'currency',x.currency,'r12_duplicate',x.source_duplicate) order by x.provider_status,x.event_kind,x.provider_account_key,x.currency,x.source_duplicate)
      from (select provider_status,event_kind,provider_account_key,currency,coalesce(source_duplicate,false) source_duplicate,
        count(*)::integer record_count,sum(amount_minor)::bigint amount_minor from categorized
        group by provider_status,event_kind,provider_account_key,currency,coalesce(source_duplicate,false)) x),'[]'::jsonb),
    'counts_by_finance_category',coalesce((select jsonb_agg(jsonb_build_object('category',x.finance_category,
      'provider_account_key',x.provider_account_key,'event_kind',x.event_kind,'count',x.record_count,
      'amount_minor',x.amount_minor,'joining_fee_minor',x.joining_fee_minor,'currency',x.currency)
      order by x.finance_category,x.provider_account_key,x.event_kind,x.currency)
      from (
        select finance_category,provider_account_key,event_kind,currency,count(*)::integer record_count,
          sum(finance_income_minor)::bigint amount_minor,sum(finance_joining_fee_minor)::bigint joining_fee_minor
        from categorized where income_eligible and not source_duplicate group by finance_category,provider_account_key,event_kind,currency
        union all
        select 'franchise_joining_fee',provider_account_key,event_kind,currency,count(*)::integer,
          sum(finance_joining_fee_minor)::bigint,sum(finance_joining_fee_minor)::bigint
        from categorized where finance_joining_fee_minor>0 and not source_duplicate group by provider_account_key,event_kind,currency
        union all
        select finance_category,provider_account_key,event_kind,currency,count(*)::integer,
          sum(coalesce(gross_minor,case when event_kind='refund' then -amount_minor else amount_minor end))::bigint,0::bigint
        from categorized where finance_category in ('unclassified','franchise_unclassified') and not source_duplicate
          and event_kind in ('payment','refund') and provider_status='succeeded'
          group by finance_category,provider_account_key,event_kind,currency
        union all
        select finance_category,'madhouse_franchise','payment',currency,count(*)::integer,
          sum(amount_minor-least(amount_minor,coalesce(joining_fee_minor,0)))::bigint,0::bigint
        from r12_join_events group by finance_category,currency
        union all
        select 'franchise_joining_fee','madhouse_franchise','payment',currency,count(*)::integer,
          sum(least(amount_minor,coalesce(joining_fee_minor,0)))::bigint,sum(least(amount_minor,coalesce(joining_fee_minor,0)))::bigint
        from r12_join_events where coalesce(joining_fee_minor,0)>0 group by currency
        union all
        select finance_category,'madhouse_franchise','payment',currency,count(*)::integer,sum(amount_minor)::bigint,0::bigint
        from r12_stripe_billing_payments group by finance_category,currency
        union all
        select 'franchise_refund_unallocated','madhouse_franchise','refund',currency,count(*)::integer,-sum(amount_minor)::bigint,0::bigint
        from r12_join_refunds group by currency
      ) x),'[]'::jsonb),
    'total_fee_minor',(select sum(fee_minor)::bigint from categorized
      where event_kind in ('payment','refund') and provider_status='succeeded' and fee_minor is not null),
    'missing_fee_count',(select count(*) from categorized
      where event_kind in ('payment','refund') and provider_status='succeeded' and fee_minor is null),
    'transactions',coalesce((select jsonb_agg(to_jsonb(q) order by q.provider_created_at desc)
      from (select t.id,t.provider_account_key,t.provider_transaction_reference,t.provider_customer_reference,
        t.provider_status,t.event_kind,t.amount_minor,t.currency,t.provider_created_at,t.gross_minor,t.fee_minor,
        t.net_minor,t.settlement_status,t.settlement_created_at,t.payout_reference,t.payment_intent_reference,
        t.reconciliation_state,t.source_duplicate as r12_duplicate,t.finance_category,t.finance_joining_fee_minor,t.income_eligible,
        t.customer_id,c.display_name as member_name
        from categorized t left join public.club_customers c on c.id=t.customer_id and c.organisation_id=t.organisation_id
        order by coalesce(t.provider_created_at,t.imported_at) desc limit p_limit) q),'[]'::jsonb)
  ) into result;
  return result;
end;
$$;
alter function public.club_list_stripe_finance_transactions(uuid,timestamptz,timestamptz,integer) owner to postgres;
revoke all on function public.club_list_stripe_finance_transactions(uuid,timestamptz,timestamptz,integer) from public,anon,authenticated;
grant execute on function public.club_list_stripe_finance_transactions(uuid,timestamptz,timestamptz,integer) to authenticated;

-- Keep wallet funding, spending, promotional issuance and outstanding liability
-- separate. Promotional issue is not revenue; purchase debits remain aggregate
-- wallet redemptions because the ledger does not identify which credit funded them.
create or replace function public.club_list_finance_madhouse_balance_secure(
  p_organisation_id uuid,p_from timestamptz,p_to timestamptz
) returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public as $$
declare v_result jsonb;
begin
  if auth.uid() is null or not public.club_capability_allowed(p_organisation_id,auth.uid(),'finance.view') then
    raise exception 'Madhouse Balance reporting access is not permitted' using errcode='42501';
  end if;
  if p_from is null or p_to is null or p_from>p_to or p_to-p_from>interval '367 days' then
    raise exception 'Finance report period is invalid' using errcode='22023';
  end if;
  with ledger as (
    select e.account_id,e.entry_type,e.amount_delta_minor,e.created_at,a.currency
    from public.club_balance_entries e join public.club_balance_accounts a on a.id=e.account_id and a.organisation_id=e.organisation_id
    where e.organisation_id=p_organisation_id and a.currency='GBP'
  ), liability as (
    select a.id account_id,coalesce(sum(e.amount_delta_minor) filter(where e.created_at<=p_to),0)::bigint amount_minor
    from public.club_balance_accounts a left join ledger e on e.account_id=a.id
    where a.organisation_id=p_organisation_id and a.currency='GBP' group by a.id
  )
  select jsonb_build_object(
    'spent_minor',coalesce((select -sum(amount_delta_minor)::bigint from ledger where entry_type='purchase' and amount_delta_minor<0 and created_at between p_from and p_to),0),
    'topups_minor',coalesce((select sum(amount_delta_minor)::bigint from ledger where entry_type='top_up' and amount_delta_minor>0 and created_at between p_from and p_to),0),
    'promotional_credit_minor',coalesce((select sum(amount_delta_minor)::bigint from ledger where entry_type='promotional_credit' and amount_delta_minor>0 and created_at between p_from and p_to),0),
    'expired_adjusted_minor',coalesce((select sum(amount_delta_minor)::bigint from ledger where entry_type in ('expiry','adjustment','manual_credit','manual_debit') and created_at between p_from and p_to),0),
    'unspent_minor',coalesce((select sum(greatest(amount_minor,0))::bigint from liability),0),
    'currency','GBP','as_of',p_to,'venue_scoped',false,
    'other_currency_accounts',(select count(*) from public.club_balance_accounts a where a.organisation_id=p_organisation_id and a.currency<>'GBP')
  ) into v_result;
  return v_result;
end;
$$;
alter function public.club_list_finance_madhouse_balance_secure(uuid,timestamptz,timestamptz) owner to postgres;
revoke all on function public.club_list_finance_madhouse_balance_secure(uuid,timestamptz,timestamptz) from public,anon,authenticated;
grant execute on function public.club_list_finance_madhouse_balance_secure(uuid,timestamptz,timestamptz) to authenticated;

do $postflight$
declare p record;
begin
  select prosecdef,proconfig,pg_get_userbyid(proowner) owner_name into p from pg_proc
    where oid=to_regprocedure('public.club_list_finance_commerce_category_report_secure(uuid,timestamptz,timestamptz,uuid)');
  if not p.prosecdef or p.owner_name<>'postgres' or not ('search_path=pg_catalog, public'=any(p.proconfig))
    or not has_function_privilege('authenticated','public.club_list_finance_commerce_category_report_secure(uuid,timestamptz,timestamptz,uuid)','EXECUTE')
    or has_function_privilege('anon','public.club_list_finance_commerce_category_report_secure(uuid,timestamptz,timestamptz,uuid)','EXECUTE') then
    raise exception 'Commerce classification reporting security postflight failed';
  end if;
  select prosecdef,proconfig,pg_get_userbyid(proowner) owner_name into p from pg_proc
    where oid=to_regprocedure('public.club_list_gocardless_finance_transactions(uuid,timestamptz,timestamptz,integer)');
  if not p.prosecdef or p.owner_name<>'postgres' or not ('search_path=pg_catalog, public'=any(p.proconfig))
    or not has_function_privilege('authenticated','public.club_list_gocardless_finance_transactions(uuid,timestamptz,timestamptz,integer)','EXECUTE')
    or has_function_privilege('anon','public.club_list_gocardless_finance_transactions(uuid,timestamptz,timestamptz,integer)','EXECUTE') then
    raise exception 'GoCardless finance reporting security postflight failed';
  end if;
  select prosecdef,proconfig,pg_get_userbyid(proowner) owner_name into p from pg_proc
    where oid=to_regprocedure('public.club_list_stripe_finance_transactions(uuid,timestamptz,timestamptz,integer)');
  if not p.prosecdef or p.owner_name<>'postgres' or not ('search_path=pg_catalog, public'=any(p.proconfig))
    or not has_function_privilege('authenticated','public.club_list_stripe_finance_transactions(uuid,timestamptz,timestamptz,integer)','EXECUTE')
    or has_function_privilege('anon','public.club_list_stripe_finance_transactions(uuid,timestamptz,timestamptz,integer)','EXECUTE') then
    raise exception 'Stripe finance reporting security postflight failed';
  end if;
  select prosecdef,proconfig,pg_get_userbyid(proowner) owner_name into p from pg_proc
    where oid=to_regprocedure('public.club_list_finance_madhouse_balance_secure(uuid,timestamptz,timestamptz)');
  if not p.prosecdef or p.owner_name<>'postgres' or not ('search_path=pg_catalog, public'=any(p.proconfig))
    or not has_function_privilege('authenticated','public.club_list_finance_madhouse_balance_secure(uuid,timestamptz,timestamptz)','EXECUTE')
    or has_function_privilege('anon','public.club_list_finance_madhouse_balance_secure(uuid,timestamptz,timestamptz)','EXECUTE') then
    raise exception 'Madhouse Balance finance reporting security postflight failed';
  end if;
  if not exists(select 1 from pg_trigger where tgrelid='public.club_order_items'::regclass
    and tgname='club_order_item_reporting_category_snapshot' and not tgisinternal) then
    raise exception 'Commerce category snapshot trigger is missing';
  end if;
end;
$postflight$;

commit;
