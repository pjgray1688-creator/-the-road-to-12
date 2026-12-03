-- Finance period membership follows collection date for scheduled items and
-- provider status-change date for provider-paid events. Provider-paid is not
-- represented as verified bank receipt.
begin;
do $preflight$
begin
  if to_regclass('public.club_provider_financial_transactions') is null
    or not exists(select 1 from information_schema.columns where table_schema='public' and table_name='club_provider_financial_transactions' and column_name='provider_status_updated_at')
    or to_regprocedure('public.club_list_gocardless_finance_transactions(uuid,timestamptz,timestamptz,integer)') is null
    or to_regprocedure('public.club_capability_allowed(uuid,uuid,text)') is null then
    raise exception 'GoCardless finance reporting prerequisites are missing';
  end if;
end;
$preflight$;

create or replace function public.club_list_gocardless_finance_transactions(
  p_organisation_id uuid,p_from timestamptz,p_to timestamptz,p_limit integer default 500
) returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public as $$
declare result jsonb; window_from timestamptz; window_to timestamptz;
begin
  if auth.uid() is null or not public.club_capability_allowed(p_organisation_id,auth.uid(),'finance.view')
    or p_from is null or p_to<=p_from or p_limit<1 or p_limit>3000 then
    raise exception 'GoCardless finance transaction access is not permitted' using errcode='42501';
  end if;
  window_from:=((p_from at time zone 'Europe/London')::date::timestamp at time zone 'Europe/London');
  window_to:=((p_to at time zone 'Europe/London')::date::timestamp at time zone 'Europe/London');
  select jsonb_build_object(
    'period_basis','Scheduled and unreceived activity uses collection date; provider-paid activity uses provider status update date. Provider-paid rows without a status update date are excluded from period income and reported as undated. Bank settlement is not verified by this report.',
    'counts_by_status',coalesce((select jsonb_agg(jsonb_build_object('status',x.provider_status,'count',x.record_count,'amount_minor',x.amount_minor,'currency',x.currency) order by x.provider_status,x.currency)
      from (select provider_status,currency,count(*)::integer record_count,sum(amount_minor)::bigint amount_minor
        from public.club_provider_financial_transactions
        where organisation_id=p_organisation_id and provider_type='gocardless'
          and (case when provider_status='paid_out' then provider_status_updated_at
            when charge_date is not null then charge_date::timestamp at time zone 'Europe/London'
            else coalesce(provider_created_at,imported_at) end)>=window_from
          and (case when provider_status='paid_out' then provider_status_updated_at
            when charge_date is not null then charge_date::timestamp at time zone 'Europe/London'
            else coalesce(provider_created_at,imported_at) end)<window_to
        group by provider_status,currency) x),'[]'::jsonb),
    'provider_paid_out_minor',coalesce((select sum(amount_minor)::bigint from public.club_provider_financial_transactions
      where organisation_id=p_organisation_id and provider_type='gocardless' and provider_status='paid_out' and currency='GBP'
        and provider_status_updated_at>=window_from
        and provider_status_updated_at<window_to),0),
    'provider_paid_out_undated_count',(select count(*) from public.club_provider_financial_transactions
      where organisation_id=p_organisation_id and provider_type='gocardless' and provider_status='paid_out'
        and provider_status_updated_at is null and provider_created_at>=window_from and provider_created_at<window_to),
    'matched_count',(select count(*) from public.club_provider_financial_transactions where organisation_id=p_organisation_id and provider_type='gocardless' and reconciliation_state='matched'
      and (case when provider_status='paid_out' then provider_status_updated_at when charge_date is not null then charge_date::timestamp at time zone 'Europe/London' else coalesce(provider_created_at,imported_at) end)>=window_from
      and (case when provider_status='paid_out' then provider_status_updated_at when charge_date is not null then charge_date::timestamp at time zone 'Europe/London' else coalesce(provider_created_at,imported_at) end)<window_to),
    'unallocated_count',(select count(*) from public.club_provider_financial_transactions where organisation_id=p_organisation_id and provider_type='gocardless' and reconciliation_state<>'matched'
      and (case when provider_status='paid_out' then provider_status_updated_at when charge_date is not null then charge_date::timestamp at time zone 'Europe/London' else coalesce(provider_created_at,imported_at) end)>=window_from
      and (case when provider_status='paid_out' then provider_status_updated_at when charge_date is not null then charge_date::timestamp at time zone 'Europe/London' else coalesce(provider_created_at,imported_at) end)<window_to),
    'transactions',coalesce((select jsonb_agg(to_jsonb(t) order by coalesce(t.provider_status_updated_at,t.provider_created_at,t.imported_at) desc)
      from (select t.id,t.provider_account_key,t.provider_transaction_reference,t.provider_customer_reference,t.provider_mandate_reference,
        t.provider_status,t.amount_minor,t.currency,t.charge_date,t.provider_created_at,t.provider_status_updated_at,
        t.arrangement_id,t.membership_id,t.customer_id,t.reconciliation_state,t.imported_at,c.display_name as member_name
        from public.club_provider_financial_transactions t
        left join public.club_customers c on c.id=t.customer_id and c.organisation_id=t.organisation_id
        where t.organisation_id=p_organisation_id and t.provider_type='gocardless'
          and (case when t.provider_status='paid_out' then t.provider_status_updated_at
            when t.charge_date is not null then t.charge_date::timestamp at time zone 'Europe/London'
            else coalesce(t.provider_created_at,t.imported_at) end)>=window_from
          and (case when t.provider_status='paid_out' then t.provider_status_updated_at
            when t.charge_date is not null then t.charge_date::timestamp at time zone 'Europe/London'
            else coalesce(t.provider_created_at,t.imported_at) end)<window_to
        order by coalesce(t.provider_status_updated_at,t.provider_created_at,t.imported_at) desc limit p_limit) t),'[]'::jsonb)
  ) into result;
  return result;
end;
$$;
alter function public.club_list_gocardless_finance_transactions(uuid,timestamptz,timestamptz,integer) owner to postgres;
revoke all on function public.club_list_gocardless_finance_transactions(uuid,timestamptz,timestamptz,integer) from public,anon;
grant execute on function public.club_list_gocardless_finance_transactions(uuid,timestamptz,timestamptz,integer) to authenticated;
do $postflight$
declare p record;
begin
  select prosecdef,proconfig,pg_get_userbyid(proowner) owner_name into p from pg_proc where oid=to_regprocedure('public.club_list_gocardless_finance_transactions(uuid,timestamptz,timestamptz,integer)');
  if not p.prosecdef or p.owner_name<>'postgres' or not ('search_path=pg_catalog, public'=any(p.proconfig))
    or not has_function_privilege('authenticated','public.club_list_gocardless_finance_transactions(uuid,timestamptz,timestamptz,integer)','EXECUTE')
    or has_function_privilege('anon','public.club_list_gocardless_finance_transactions(uuid,timestamptz,timestamptz,integer)','EXECUTE') then
    raise exception 'GoCardless Finance reporting security postflight failed';
  end if;
end;
$postflight$;
commit;
