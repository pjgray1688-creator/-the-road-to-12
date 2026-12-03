-- Forward-only finance RPC repair. The legacy staff-access expansion contains
-- this read function, but is intentionally not replayed because it also alters
-- unrelated staff projections. This migration installs the finance contract
-- directly and applies the same organisation and venue boundaries.
begin;

do $preflight$
begin
  if to_regprocedure('public.club_capability_allowed(uuid,uuid,text)') is null
     or to_regprocedure('public.club_location_authorized(uuid,uuid)') is null
     or to_regprocedure('public.club_has_active_role(uuid,text[])') is null
     or to_regclass('public.club_orders') is null
     or to_regclass('public.club_order_items') is null
     or to_regclass('public.club_payments') is null
     or to_regclass('public.club_refunds') is null
     or to_regclass('public.club_locations') is null then
    raise exception 'Finance report prerequisites are missing';
  end if;
  if exists(select 1 from (values
    ('club_orders','id'),('club_orders','organisation_id'),('club_orders','location_id'),('club_orders','status'),
    ('club_orders','subtotal_minor'),('club_orders','discount_minor'),('club_orders','total_minor'),('club_orders','currency'),('club_orders','channel'),('club_orders','created_at'),
    ('club_order_items','order_id'),('club_order_items','organisation_id'),('club_order_items','product_name'),('club_order_items','quantity'),('club_order_items','created_at'),('club_order_items','reporting_category'),
    ('club_payments','id'),('club_payments','order_id'),('club_payments','organisation_id'),('club_payments','created_at'),('club_payments','method'),('club_payments','amount_minor'),('club_payments','currency'),('club_payments','status'),('club_payments','stripe_merchant_entity'),
    ('club_refunds','amount_minor'),('club_refunds','order_id'),('club_refunds','organisation_id'),('club_refunds','created_at')
  ) required(table_name,column_name) where not exists(select 1 from information_schema.columns c
    where c.table_schema='public' and c.table_name=required.table_name and c.column_name=required.column_name)) then
    raise exception 'Finance report source columns are incomplete';
  end if;
end;
$preflight$;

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
      'id',p.id,'order_id',p.order_id,'created_at',p.created_at,'method',p.method,
      'amount_minor',p.amount_minor,'currency',p.currency,'status',p.status,'stripe_merchant_entity',p.stripe_merchant_entity
    ) order by p.created_at),'[]'::jsonb)
      from public.club_payments p join public.club_orders o on o.id=p.order_id and o.organisation_id=p.organisation_id
      where p.organisation_id=p_organisation_id and p.created_at between p_from and p_to
        and (p_location_id is null or o.location_id=p_location_id)
        and (public.club_location_authorized(p_organisation_id,o.location_id) or public.club_has_active_role(p_organisation_id,array['owner','gym_admin']))),
    'refunds',(select coalesce(jsonb_agg(jsonb_build_object('amount_minor',r.amount_minor,'order_id',r.order_id,'created_at',r.created_at,'currency',o.currency) order by r.created_at),'[]'::jsonb)
      from public.club_refunds r join public.club_orders o on o.id=r.order_id and o.organisation_id=r.organisation_id
      where r.organisation_id=p_organisation_id and r.created_at between p_from and p_to
        and (p_location_id is null or o.location_id=p_location_id)
        and (public.club_location_authorized(p_organisation_id,o.location_id) or public.club_has_active_role(p_organisation_id,array['owner','gym_admin']))));
end;
$$;
revoke all on function public.club_list_finance_reconciliation(uuid,timestamptz,timestamptz,uuid) from public,anon,authenticated;
grant execute on function public.club_list_finance_reconciliation(uuid,timestamptz,timestamptz,uuid) to authenticated;

-- Reassert the Glow report with the same date and venue rules. Its source data
-- remains separate from commerce and Madhouse Balance to avoid double counts.
do $glow_preflight$
begin
  if to_regclass('public.club_glow_sales') is null then raise exception 'Glow Zone finance source is missing'; end if;
  if exists(select 1 from (values ('id'),('organisation_id'),('location_id'),('amount_minor'),('status'),('created_at'),('tender_type'),('minutes')) required(column_name)
      where not exists(select 1 from information_schema.columns c where c.table_schema='public' and c.table_name='club_glow_sales' and c.column_name=required.column_name)) then
    raise exception 'Glow Zone finance source columns are incomplete';
  end if;
end;
$glow_preflight$;

create or replace function public.club_list_glow_finance_report(
  p_organisation_id uuid,p_from timestamptz,p_to timestamptz,p_location_id uuid default null
) returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public as $$
declare result jsonb;
begin
  if auth.uid() is null or not public.club_capability_allowed(p_organisation_id,auth.uid(),'finance.view') then
    raise exception 'Glow finance access is not permitted' using errcode='42501';
  end if;
  if p_from is null or p_to is null or p_from>p_to or p_to-p_from>interval '367 days' then
    raise exception 'Glow finance date range is invalid' using errcode='22023';
  end if;
  if p_location_id is not null and (not exists(select 1 from public.club_locations l where l.id=p_location_id and l.organisation_id=p_organisation_id and l.active)
      or not (public.club_location_authorized(p_organisation_id,p_location_id) or public.club_has_active_role(p_organisation_id,array['owner','gym_admin']))) then
    raise exception 'Glow finance location is outside authorised scope' using errcode='42501';
  end if;
  select jsonb_build_object(
    'records',coalesce(jsonb_agg(jsonb_build_object('id',s.id,'amount_minor',s.amount_minor,'location_id',s.location_id,'status',s.status,
      'created_at',s.created_at,'tender_type',s.tender_type,'minutes',s.minutes) order by s.created_at desc),'[]'::jsonb),
    'total_minor',coalesce(sum(s.amount_minor),0),'completed_count',count(s.id),'minutes_sold',coalesce(sum(s.minutes),0)
  ) into result from public.club_glow_sales s
  where s.organisation_id=p_organisation_id and s.status='completed'
    and s.created_at>=p_from and s.created_at<=p_to
    and (p_location_id is null or s.location_id=p_location_id)
    and (public.club_location_authorized(p_organisation_id,s.location_id) or public.club_has_active_role(p_organisation_id,array['owner','gym_admin']));
  return result;
end;
$$;
revoke all on function public.club_list_glow_finance_report(uuid,timestamptz,timestamptz,uuid) from public,anon,authenticated;
grant execute on function public.club_list_glow_finance_report(uuid,timestamptz,timestamptz,uuid) to authenticated;

-- Stripe financial history is a separate provider source. Expose it to Finance
-- with the same capability boundary so imported records become visible without
-- adding them to R12 commerce totals a second time.
create or replace function public.club_list_stripe_finance_transactions(
  p_organisation_id uuid,p_from timestamptz,p_to timestamptz,p_limit integer default 3000
) returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public as $$
declare result jsonb;
begin
  if auth.uid() is null or not public.club_capability_allowed(p_organisation_id,auth.uid(),'finance.view')
    or p_from is null or p_to<=p_from or p_limit<1 or p_limit>3000 then
    raise exception 'Stripe finance transaction access is not permitted' using errcode='42501';
  end if;
  select jsonb_build_object(
    'total_count',(select count(*) from public.club_provider_financial_transactions t
      where t.organisation_id=p_organisation_id and t.provider_type='stripe'
        and coalesce(t.provider_created_at,t.imported_at)>=p_from and coalesce(t.provider_created_at,t.imported_at)<p_to),
    'counts_by_status',coalesce((select jsonb_agg(jsonb_build_object('status',x.provider_status,'event_kind',x.event_kind,
      'provider_account_key',x.provider_account_key,'count',x.record_count,'amount_minor',x.amount_minor,'currency',x.currency) order by x.provider_status,x.event_kind,x.provider_account_key,x.currency)
      from (select provider_status,event_kind,provider_account_key,currency,count(*)::integer record_count,sum(amount_minor)::bigint amount_minor
        from public.club_provider_financial_transactions where organisation_id=p_organisation_id and provider_type='stripe'
          and coalesce(provider_created_at,imported_at)>=p_from and coalesce(provider_created_at,imported_at)<p_to
        group by provider_status,event_kind,provider_account_key,currency) x),'[]'::jsonb),
    'duplicate_count',(select count(*) from public.club_provider_financial_transactions t
      where t.organisation_id=p_organisation_id and t.provider_type='stripe' and t.r12_duplicate
        and coalesce(t.provider_created_at,t.imported_at)>=p_from and coalesce(t.provider_created_at,t.imported_at)<p_to),
    'transactions',coalesce((select jsonb_agg(to_jsonb(q) order by q.provider_created_at desc)
      from (select t.id,t.provider_account_key,t.provider_transaction_reference,t.provider_customer_reference,
        t.provider_status,t.event_kind,t.amount_minor,t.currency,t.provider_created_at,t.gross_minor,t.fee_minor,t.net_minor,
        t.settlement_status,t.settlement_created_at,t.payout_reference,t.payment_intent_reference,
        t.reconciliation_state,t.r12_duplicate,t.customer_id,c.display_name as member_name
        from public.club_provider_financial_transactions t
        left join public.club_customers c on c.id=t.customer_id and c.organisation_id=t.organisation_id
        where t.organisation_id=p_organisation_id and t.provider_type='stripe'
          and coalesce(t.provider_created_at,t.imported_at)>=p_from and coalesce(t.provider_created_at,t.imported_at)<p_to
        order by coalesce(t.provider_created_at,t.imported_at) desc limit p_limit) q),'[]'::jsonb)
  ) into result;
  return result;
end;
$$;
revoke all on function public.club_list_stripe_finance_transactions(uuid,timestamptz,timestamptz,integer) from public,anon,authenticated;
grant execute on function public.club_list_stripe_finance_transactions(uuid,timestamptz,timestamptz,integer) to authenticated;

commit;
