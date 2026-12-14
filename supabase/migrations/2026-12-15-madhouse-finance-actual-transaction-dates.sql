-- Forward correction to the published Madhouse finance reporting release.
begin;
do $$
begin
  if to_regclass('public.club_orders') is null or to_regclass('public.club_order_items') is null
    or to_regclass('public.club_payments') is null or to_regclass('public.club_refunds') is null
    or to_regclass('public.club_refund_line_allocations') is null or to_regclass('public.club_commerce_products') is null
    or to_regclass('public.club_provider_financial_transactions') is null
    or to_regclass('public.club_membership_billing_payments') is null
    or to_regclass('public.club_membership_billing_provider_events') is null
    or to_regclass('public.club_customers') is null
    or to_regprocedure('public.club_capability_allowed(uuid,uuid,text)') is null
    or to_regprocedure('public.club_list_finance_reconciliation(uuid,timestamptz,timestamptz,uuid)') is null
    or to_regprocedure('public.club_location_authorized(uuid,uuid)') is null
    or to_regprocedure('public.club_has_active_role(uuid,text[])') is null then
    raise exception 'Finance transaction-date correction prerequisites are missing';
  end if;
  if not exists(select 1 from information_schema.columns where table_schema='public' and table_name='club_provider_financial_transactions' and column_name='provider_status_updated_at')
     or not exists(select 1 from information_schema.columns where table_schema='public' and table_name='club_provider_financial_transactions' and column_name='charge_date') then
    raise exception 'Finance transaction-date columns are missing';
  end if;
  if not exists(select 1 from information_schema.columns where table_schema='public' and table_name='club_payments' and column_name='created_at')
     or not exists(select 1 from information_schema.columns where table_schema='public' and table_name='club_payments' and column_name='received_at')
     or not exists(select 1 from information_schema.columns where table_schema='public' and table_name='club_refunds' and column_name='created_at') then
    raise exception 'Commerce receipt or refund transaction date columns are missing';
  end if;
end $$;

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
      'club_order_items',(select coalesce(jsonb_agg(jsonb_build_object('product_name',i.product_name,'quantity',i.quantity,'reporting_category',i.reporting_category) order by i.created_at),'[]'::jsonb)
        from public.club_order_items i where i.order_id=o.id and i.organisation_id=o.organisation_id)
    ) order by o.created_at desc),'[]'::jsonb)
      from public.club_orders o where o.organisation_id=p_organisation_id and o.created_at between p_from and p_to
        and (p_location_id is null or o.location_id=p_location_id)
        and (public.club_location_authorized(p_organisation_id,o.location_id) or public.club_has_active_role(p_organisation_id,array['owner','gym_admin']))),
    'payments',(select coalesce(jsonb_agg(jsonb_build_object(
      'id',p.id,'order_id',p.order_id,'created_at',coalesce(p.received_at,p.created_at),'recorded_at',p.created_at,'method',p.method,
      'amount_minor',p.amount_minor,'currency',p.currency,'status',p.status,'stripe_merchant_entity',p.stripe_merchant_entity
    ) order by coalesce(p.received_at,p.created_at)),'[]'::jsonb)
      from public.club_payments p join public.club_orders o on o.id=p.order_id and o.organisation_id=p.organisation_id
      where p.organisation_id=p_organisation_id and coalesce(p.received_at,p.created_at)>=p_from and coalesce(p.received_at,p.created_at)<=p_to
        and (p_location_id is null or o.location_id=p_location_id)
        and (public.club_location_authorized(p_organisation_id,o.location_id) or public.club_has_active_role(p_organisation_id,array['owner','gym_admin']))),
    'refunds',(select coalesce(jsonb_agg(jsonb_build_object('amount_minor',r.amount_minor,'order_id',r.order_id,'created_at',r.created_at,'currency',o.currency) order by r.created_at),'[]'::jsonb)
      from public.club_refunds r join public.club_orders o on o.id=r.order_id and o.organisation_id=r.organisation_id
      where r.organisation_id=p_organisation_id and r.created_at>=p_from and r.created_at<=p_to
        and (p_location_id is null or o.location_id=p_location_id)
        and (public.club_location_authorized(p_organisation_id,o.location_id) or public.club_has_active_role(p_organisation_id,array['owner','gym_admin']))));
end;
$$;
alter function public.club_list_finance_reconciliation(uuid,timestamptz,timestamptz,uuid) owner to postgres;
revoke all on function public.club_list_finance_reconciliation(uuid,timestamptz,timestamptz,uuid) from public,anon,authenticated;
grant execute on function public.club_list_finance_reconciliation(uuid,timestamptz,timestamptz,uuid) to authenticated;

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
  select count(distinct o.id) into v_excluded_non_gbp from public.club_orders o join public.club_payments p on p.order_id=o.id and p.organisation_id=o.organisation_id where o.organisation_id=p_organisation_id
    and coalesce(p.received_at,p.created_at)>=p_from and coalesce(p.received_at,p.created_at)<=p_to and p.status in ('paid','partially_refunded','refunded') and p.method<>'balance' and o.currency<>'GBP'
    and (p_location_id is null or o.location_id=p_location_id)
    and (public.club_location_authorized(p_organisation_id,o.location_id) or public.club_has_active_role(p_organisation_id,array['gym_admin','owner']));
  select coalesce(sum(greatest(0,r.amount_minor-coalesce(a.allocated_minor,0))),0),
    count(*) filter(where r.amount_minor>coalesce(a.allocated_minor,0))
    into v_unallocated_minor,v_unallocated_count
    from public.club_refunds r join public.club_orders o on o.id=r.order_id and o.organisation_id=r.organisation_id
    join public.club_payments p on p.id=r.payment_id and p.organisation_id=r.organisation_id
    left join lateral(select sum(x.amount_minor)::bigint allocated_minor from public.club_refund_line_allocations x
      where x.refund_id=r.id and x.organisation_id=r.organisation_id) a on true
    where r.organisation_id=p_organisation_id and r.created_at>=p_from and r.created_at<=p_to and p.method<>'balance' and o.currency='GBP'
      and (p_location_id is null or o.location_id=p_location_id)
      and (public.club_location_authorized(p_organisation_id,o.location_id) or public.club_has_active_role(p_organisation_id,array['gym_admin','owner']));
  with eligible_receipts as (
    select p.id receipt_id,p.organisation_id,p.order_id,p.amount_minor receipt_minor,o.location_id,o.subtotal_minor,o.currency
    from public.club_payments p join public.club_orders o on o.id=p.order_id and o.organisation_id=p.organisation_id
    where p.organisation_id=p_organisation_id and coalesce(p.received_at,p.created_at)>=p_from and coalesce(p.received_at,p.created_at)<=p_to
      and p.status in ('paid','partially_refunded','refunded') and p.method<>'balance' and o.currency='GBP'
      and (p_location_id is null or o.location_id=p_location_id)
      and (public.club_location_authorized(p_organisation_id,o.location_id) or public.club_has_active_role(p_organisation_id,array['gym_admin','owner']))
  ), line_values as (
    select i.id item_id,i.organisation_id,i.order_id,r.receipt_id,
      case when lower(coalesce(cp.category,'')) in ('day_pass','gym_day_pass') then 'franchise_day_pass'
        when lower(coalesce(cp.category,'')) in ('week_pass','gym_week_pass') then 'franchise_week_pass'
        when lower(coalesce(cp.category,'')) in ('membership','gym_membership') then 'franchise_membership_unclassified'
        when lower(coalesce(cp.category,'')) in ('glow_zone','glow_zone_service') then 'glow_zone'
        when coalesce(nullif(i.reporting_category,''),'uncategorized')='uncategorized'
        then 'other_products_services' else i.reporting_category end category,
      case when r.subtotal_minor=0 then 0 else floor(i.line_total_minor::numeric*r.receipt_minor/r.subtotal_minor)::integer end allocated_minor,
      r.receipt_minor,row_number() over(partition by r.receipt_id order by i.created_at,i.id) line_no,
      count(*) over(partition by r.receipt_id) line_count,
      sum(case when r.subtotal_minor=0 then 0 else floor(i.line_total_minor::numeric*r.receipt_minor/r.subtotal_minor)::integer end) over(partition by r.receipt_id) allocated_sum
    from eligible_receipts r join public.club_order_items i on i.order_id=r.order_id and i.organisation_id=r.organisation_id
      left join public.club_commerce_products cp on cp.id=i.product_id and cp.organisation_id=i.organisation_id
  ), category_sales as (
    select category,sum(allocated_minor+case when line_no=line_count then receipt_minor-allocated_sum else 0 end)::bigint sales_minor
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
    join public.club_payments p on p.id=r.payment_id and p.organisation_id=r.organisation_id
    join public.club_order_items i on i.id=a.order_item_id and i.organisation_id=a.organisation_id
    left join public.club_commerce_products cp on cp.id=i.product_id and cp.organisation_id=i.organisation_id
    join public.club_orders o on o.id=r.order_id and o.organisation_id=r.organisation_id
    where r.organisation_id=p_organisation_id and r.created_at>=p_from and r.created_at<=p_to and p.method<>'balance' and o.currency='GBP'
      and (p_location_id is null or o.location_id=p_location_id)
      and (public.club_location_authorized(p_organisation_id,o.location_id) or public.club_has_active_role(p_organisation_id,array['gym_admin','owner']))
    group by 1
  ), categories as (select category from category_sales union select category from category_refunds)
  select coalesce(jsonb_agg(jsonb_build_object('category',c.category,'sales_minor',coalesce(s.sales_minor,0),
    'refund_minor',coalesce(r.refund_minor,0),'net_minor',coalesce(s.sales_minor,0)-coalesce(r.refund_minor,0)) order by c.category),'[]'::jsonb)
  into v_rows from categories c left join category_sales s using(category) left join category_refunds r using(category);
  return jsonb_build_object('from',p_from,'to',p_to,'location_id',p_location_id,'currency','GBP',
    'basis','non-balance customer receipts by coalesce(club_payments.received_at,club_payments.created_at); line refunds by club_refunds.created_at. Provider refunds use provider refund event timestamps, never original charge dates.',
    'uncategorized_policy','Non-balance customer receipts on confirmed commerce orders without a detailed category are included in Other products & Services; membership and pass checkouts are reported from their membership records.',
    'categories',v_rows,'unallocated_refunds_minor',v_unallocated_minor,'unallocated_refunds_count',v_unallocated_count,
    'excluded_non_gbp_orders',v_excluded_non_gbp);
end;
$$;
alter function public.club_list_finance_commerce_category_report_secure(uuid,timestamptz,timestamptz,uuid) owner to postgres;
revoke all on function public.club_list_finance_commerce_category_report_secure(uuid,timestamptz,timestamptz,uuid) from public,anon,authenticated;
grant execute on function public.club_list_finance_commerce_category_report_secure(uuid,timestamptz,timestamptz,uuid) to authenticated;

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
    case when t.provider_status in ('paid_out','refunded','partially_refunded','charged_back')
      then t.provider_status_updated_at
      when t.charge_date is not null then t.charge_date::timestamp at time zone 'Europe/London'
      else null end as report_at
    from public.club_provider_financial_transactions t
    where t.organisation_id=p_organisation_id and t.provider_type='gocardless'
  ), in_period as (select * from base where report_at>=window_from and report_at<window_to)
  select jsonb_build_object(
    'period_basis','Provider-paid and refund/reversal statuses use the provider status-update timestamp; scheduled and other non-terminal statuses use the verified collection date. Missing transaction dates remain unresolved and are excluded from dated totals. Imported duplicates are excluded from income. Provider-paid status does not verify bank settlement.',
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
      and provider_status_updated_at is null),
    'undated_provider_record_count',(select count(*) from base where report_at is null),
    'undated_provider_amount_minor',(select coalesce(sum(amount_minor),0)::bigint from base where report_at is null and currency='GBP'),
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
do $$
begin
  if not has_function_privilege('authenticated','public.club_list_finance_commerce_category_report_secure(uuid,timestamptz,timestamptz,uuid)','EXECUTE')
    or has_function_privilege('anon','public.club_list_finance_commerce_category_report_secure(uuid,timestamptz,timestamptz,uuid)','EXECUTE')
    or not has_function_privilege('authenticated','public.club_list_gocardless_finance_transactions(uuid,timestamptz,timestamptz,integer)','EXECUTE')
    or has_function_privilege('anon','public.club_list_gocardless_finance_transactions(uuid,timestamptz,timestamptz,integer)','EXECUTE') then
    raise exception 'Finance report RPC permission verification failed';
  end if;
end $$;
commit;
