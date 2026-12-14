-- Forward-only repair for the 2026-12-15 GoCardless date regression.
-- Paid historical membership collections fall back to verified scheduled charge_date.
-- Refund/chargeback rows require their own status timestamp; never reuse charge_date.
begin;

do $preflight$
begin
  if to_regprocedure('public.club_list_gocardless_finance_transactions(uuid,timestamptz,timestamptz,integer)') is null
     or to_regclass('public.club_provider_financial_transactions') is null
     or to_regclass('public.club_membership_billing_payments') is null
     or to_regclass('public.club_membership_billing_obligations') is null
     or to_regclass('public.club_membership_billing_provider_events') is null
     or to_regclass('public.club_customers') is null
     or to_regclass('public.club_organisations') is null
     or to_regclass('public.club_audit_events') is null
     or to_regprocedure('public.club_capability_allowed(uuid,uuid,text)') is null then
    raise exception 'GoCardless finance reporting prerequisites are missing';
  end if;
  if not exists(select 1 from information_schema.columns where table_schema='public' and table_name='club_provider_financial_transactions' and column_name='charge_date')
     or not exists(select 1 from information_schema.columns where table_schema='public' and table_name='club_provider_financial_transactions' and column_name='provider_status_updated_at')
     or not exists(select 1 from information_schema.columns where table_schema='public' and table_name='club_provider_financial_transactions' and column_name='r12_duplicate') then
    raise exception 'GoCardless finance date or duplicate columns are missing';
  end if;
  if not has_function_privilege('authenticated','public.club_list_gocardless_finance_transactions(uuid,timestamptz,timestamptz,integer)','EXECUTE')
     or has_function_privilege('anon','public.club_list_gocardless_finance_transactions(uuid,timestamptz,timestamptz,integer)','EXECUTE') then
    raise exception 'GoCardless finance reporting permissions are invalid';
  end if;
end;
$preflight$;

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
      then t.provider_status_updated_at
      when t.charge_date is not null then t.charge_date::timestamp at time zone 'Europe/London'
      else null end as report_at,
    case when t.provider_status='paid_out' and t.provider_status_updated_at is not null then 'provider status date'
      when t.provider_status='paid_out' and t.charge_date is not null then 'scheduled charge date (historical reporting basis)'
      when t.provider_status in ('refunded','partially_refunded','charged_back') and t.provider_status_updated_at is not null then 'provider reversal status date'
      when t.provider_status in ('refunded','partially_refunded','charged_back') then null
      when t.charge_date is not null then 'scheduled charge date'
      else null end as report_date_basis
    from public.club_provider_financial_transactions t
    where t.organisation_id=p_organisation_id and t.provider_type='gocardless'
  ), in_period as (select * from base where report_at>=window_from and report_at<window_to)
  select jsonb_build_object(
    'period_basis','Historical GoCardless membership receipts use provider status date when present; otherwise the verified scheduled charge date is the reporting basis. This is not the provider payout date or bank settlement date. Refunds and chargebacks use their own provider reversal status date only; their original charge date is never reused. Failed, cancelled, pending and confirmed payments are not received income. Imported R12 duplicates are excluded.',
    'counts_by_status',coalesce((select jsonb_agg(jsonb_build_object('status',x.provider_status,'count',x.record_count,
      'amount_minor',x.amount_minor,'currency',x.currency,'r12_duplicate',x.duplicate_with_r12)
      order by x.provider_status,x.currency,x.duplicate_with_r12)
      from (select provider_status,currency,duplicate_with_r12,count(*)::integer record_count,sum(amount_minor)::bigint amount_minor
        from in_period group by provider_status,currency,duplicate_with_r12) x),'[]'::jsonb),
    'provider_paid_out_minor',coalesce((select sum(amount_minor)::bigint from in_period
      where provider_status='paid_out' and currency='GBP' and not duplicate_with_r12),0),
    'provider_paid_out_unclassified_minor',0,
    'provider_paid_out_without_membership_link_count',(select count(*) from in_period where provider_status='paid_out' and not duplicate_with_r12 and membership_id is null and arrangement_id is null),
    'provider_refunds_minor',coalesce((select sum(amount_minor)::bigint from in_period
      where provider_status in ('refunded','partially_refunded') and currency='GBP' and not duplicate_with_r12),0),
    'provider_refunds_undated_count',(select count(*) from base where provider_status in ('refunded','partially_refunded') and report_at is null and not duplicate_with_r12),
    'provider_chargebacks_minor',coalesce((select sum(amount_minor)::bigint from in_period
      where provider_status='charged_back' and currency='GBP' and not duplicate_with_r12),0),
    'provider_chargebacks_count',(select count(*) from in_period where provider_status='charged_back' and currency='GBP' and not duplicate_with_r12),
    'r12_membership_paid_minor',coalesce((select sum(bp.amount_minor)::bigint
      from public.club_membership_billing_payments bp
      join public.club_membership_billing_obligations ob on ob.id=bp.obligation_id and ob.organisation_id=bp.organisation_id
      where bp.organisation_id=p_organisation_id and ob.provider_type='gocardless' and bp.currency='GBP'
        and bp.occurred_at>=window_from and bp.occurred_at<window_to),0),
    'r12_membership_paid_count',(select count(*) from public.club_membership_billing_payments bp
      join public.club_membership_billing_obligations ob on ob.id=bp.obligation_id and ob.organisation_id=bp.organisation_id
      where bp.organisation_id=p_organisation_id and ob.provider_type='gocardless' and bp.currency='GBP'
        and bp.occurred_at>=window_from and bp.occurred_at<window_to),
    'provider_paid_out_undated_count',(select count(*) from base where provider_status='paid_out' and report_at is null),
    'provider_paid_out_unmatched_count',(select count(*) from in_period where provider_status='paid_out' and not duplicate_with_r12 and reconciliation_state<>'matched'),
    'undated_provider_record_count',(select count(*) from base where report_at is null),
    'undated_provider_amount_minor',(select coalesce(sum(amount_minor),0)::bigint from base where report_at is null and currency='GBP' and not duplicate_with_r12),
    'undated_chargeback_count',(select count(*) from base where provider_status='charged_back' and report_at is null and not duplicate_with_r12),
    'undated_chargeback_amount_minor',(select coalesce(sum(amount_minor),0)::bigint from base where provider_status='charged_back' and report_at is null and currency='GBP' and not duplicate_with_r12),
    'undated_reversals',coalesce((select jsonb_agg(jsonb_build_object('id',t.id,'provider_account_key',t.provider_account_key,'provider_transaction_reference',t.provider_transaction_reference,'provider_status',t.provider_status,'amount_minor',t.amount_minor,'currency',t.currency,'original_charge_date',t.charge_date,'provider_created_at',t.provider_created_at,'r12_duplicate',t.duplicate_with_r12) order by t.provider_created_at) from base t where t.provider_status in ('refunded','partially_refunded','charged_back') and t.report_at is null),'[]'::jsonb),
    'duplicate_count',(select count(*) from in_period where duplicate_with_r12),
    'matched_count',(select count(*) from in_period where reconciliation_state='matched' and not duplicate_with_r12),
    'unallocated_count',(select count(*) from in_period where reconciliation_state<>'matched' and not duplicate_with_r12),
    'total_count',(select count(*) from in_period),
    'transactions',coalesce((select jsonb_agg(to_jsonb(q) order by q.report_at desc)
      from (select t.id,t.provider_account_key,t.provider_transaction_reference,t.provider_customer_reference,
        t.provider_mandate_reference,t.provider_status,t.amount_minor,t.currency,t.charge_date,t.provider_created_at,
        t.provider_status_updated_at,t.arrangement_id,t.membership_id,t.customer_id,t.reconciliation_state,
        t.imported_at,t.report_at,t.report_date_basis,t.duplicate_with_r12 as r12_duplicate,c.display_name as member_name
        from in_period t left join public.club_customers c on c.id=t.customer_id and c.organisation_id=t.organisation_id
        order by t.report_at desc limit p_limit) q),'[]'::jsonb)
  ) into result;
  return result;
end;
$$;
alter function public.club_list_gocardless_finance_transactions(uuid,timestamptz,timestamptz,integer) owner to postgres;
revoke all on function public.club_list_gocardless_finance_transactions(uuid,timestamptz,timestamptz,integer) from public,anon;
grant execute on function public.club_list_gocardless_finance_transactions(uuid,timestamptz,timestamptz,integer) to authenticated;

do $postflight$
declare v_definition text; v_normalized text;
begin
  select pg_get_functiondef('public.club_list_gocardless_finance_transactions(uuid,timestamptz,timestamptz,integer)'::regprocedure)
    into v_definition;
  v_normalized:=regexp_replace(v_definition,'[[:space:]]+','','g');
  if position('coalesce(t.provider_status_updated_at,t.charge_date::timestampattimezone''Europe/London'')' in v_normalized)=0
     or position('whent.provider_statusin(''refunded'',''partially_refunded'',''charged_back'')thent.provider_status_updated_at' in v_normalized)=0
     or not has_function_privilege('authenticated','public.club_list_gocardless_finance_transactions(uuid,timestamptz,timestamptz,integer)','EXECUTE')
     or has_function_privilege('anon','public.club_list_gocardless_finance_transactions(uuid,timestamptz,timestamptz,integer)','EXECUTE') then
    raise exception 'GoCardless charge-date repair postflight failed';
  end if;
end;
$postflight$;

-- Classification overrides preserve immutable provider facts and provide an
-- audited management decision for ambiguous historical Stripe payments.
create table if not exists public.club_provider_financial_classification_overrides (
  organisation_id uuid not null references public.club_organisations(id) on delete cascade,
  provider_transaction_id uuid not null references public.club_provider_financial_transactions(id) on delete cascade,
  category text not null check(category in ('franchise_membership','products_services','glow_zone','unclassified')),
  reason text not null check(length(btrim(reason)) between 10 and 500),
  updated_by uuid not null references auth.users(id),
  updated_at timestamptz not null default now(),
  primary key(organisation_id,provider_transaction_id)
);
alter table public.club_provider_financial_classification_overrides owner to postgres;
alter table public.club_provider_financial_classification_overrides enable row level security;
revoke all on public.club_provider_financial_classification_overrides from public,anon,authenticated,service_role;
drop policy if exists club_provider_finance_classification_override_read on public.club_provider_financial_classification_overrides;
create policy club_provider_finance_classification_override_read on public.club_provider_financial_classification_overrides
for select to authenticated using (public.club_capability_allowed(organisation_id,auth.uid(),'finance.view'));
grant select on public.club_provider_financial_classification_overrides to authenticated;

create or replace function public.club_list_provider_finance_classification_overrides(p_organisation_id uuid,p_from timestamptz,p_to timestamptz)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public as $$
declare result jsonb;
begin
  if auth.uid() is null or not public.club_capability_allowed(p_organisation_id,auth.uid(),'finance.view') or p_from is null or p_to<=p_from or p_to-p_from>interval '367 days' then
    raise exception 'Provider classification review is not permitted' using errcode='42501';
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('provider_transaction_id',o.provider_transaction_id,'category',o.category,'reason',o.reason,'updated_at',o.updated_at,'updated_by',o.updated_by) order by o.updated_at desc),'[]'::jsonb)
    into result from public.club_provider_financial_classification_overrides o
    join public.club_provider_financial_transactions t on t.id=o.provider_transaction_id and t.organisation_id=o.organisation_id
    where o.organisation_id=p_organisation_id and t.provider_type='stripe' and t.provider_created_at>=p_from and t.provider_created_at<p_to;
  return result;
end;
$$;

create or replace function public.club_set_provider_finance_classification_override(p_organisation_id uuid,p_provider_transaction_id uuid,p_category text,p_reason text)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare actor_role text; t public.club_provider_financial_transactions%rowtype; previous_category text;
begin
  if auth.uid() is null or not public.club_capability_allowed(p_organisation_id,auth.uid(),'finance.view')
     or p_category not in ('franchise_membership','products_services','glow_zone','unclassified')
     or length(btrim(coalesce(p_reason,''))) not between 10 and 500 then
    raise exception 'Provider classification override is invalid' using errcode='22023';
  end if;
  select role into actor_role from public.club_members where organisation_id=p_organisation_id and user_id=auth.uid() and active and role in ('owner','gym_admin') limit 1;
  if actor_role is null then raise exception 'Only Madhouse owners and authorised managers can classify provider payments' using errcode='42501'; end if;
  select * into t from public.club_provider_financial_transactions where id=p_provider_transaction_id and organisation_id=p_organisation_id
    and provider_type='stripe' and event_kind='payment' and provider_status='succeeded' and not coalesce(r12_duplicate,false) for update;
  if t.id is null then raise exception 'Only successful, non-duplicate imported Stripe payments can be classified' using errcode='23514'; end if;
  select category into previous_category from public.club_provider_financial_classification_overrides where organisation_id=p_organisation_id and provider_transaction_id=p_provider_transaction_id;
  insert into public.club_provider_financial_classification_overrides(organisation_id,provider_transaction_id,category,reason,updated_by,updated_at)
    values(p_organisation_id,p_provider_transaction_id,p_category,btrim(p_reason),auth.uid(),now())
    on conflict(organisation_id,provider_transaction_id) do update set category=excluded.category,reason=excluded.reason,updated_by=excluded.updated_by,updated_at=now();
  insert into public.club_audit_events(organisation_id,actor_user_id,actor_role,action,target_type,target_id,reason,metadata)
    values(p_organisation_id,auth.uid(),actor_role,'finance.provider_classification_corrected','club_provider_financial_transactions',p_provider_transaction_id,btrim(p_reason),
      jsonb_build_object('provider_account_key',t.provider_account_key,'provider_transaction_reference',t.provider_transaction_reference,'previous_category',previous_category,'category',p_category,'provider_record_unchanged',true));
  return jsonb_build_object('updated',true,'provider_transaction_id',p_provider_transaction_id,'category',p_category);
end;
$$;

alter function public.club_list_provider_finance_classification_overrides(uuid,timestamptz,timestamptz) owner to postgres;
alter function public.club_set_provider_finance_classification_override(uuid,uuid,text,text) owner to postgres;
revoke all on function public.club_list_provider_finance_classification_overrides(uuid,timestamptz,timestamptz) from public,anon,authenticated;
revoke all on function public.club_set_provider_finance_classification_override(uuid,uuid,text,text) from public,anon,authenticated;
grant execute on function public.club_list_provider_finance_classification_overrides(uuid,timestamptz,timestamptz) to authenticated;
grant execute on function public.club_set_provider_finance_classification_override(uuid,uuid,text,text) to authenticated;

do $classification_postflight$
begin
  if has_table_privilege('anon','public.club_provider_financial_classification_overrides','SELECT')
     or has_table_privilege('authenticated','public.club_provider_financial_classification_overrides','INSERT')
     or has_table_privilege('authenticated','public.club_provider_financial_classification_overrides','UPDATE')
     or not has_function_privilege('authenticated','public.club_list_provider_finance_classification_overrides(uuid,timestamptz,timestamptz)','EXECUTE')
     or not has_function_privilege('authenticated','public.club_set_provider_finance_classification_override(uuid,uuid,text,text)','EXECUTE')
     or has_function_privilege('anon','public.club_set_provider_finance_classification_override(uuid,uuid,text,text)','EXECUTE') then
    raise exception 'Historical classification override permissions are invalid';
  end if;
end;
$classification_postflight$;

commit;
