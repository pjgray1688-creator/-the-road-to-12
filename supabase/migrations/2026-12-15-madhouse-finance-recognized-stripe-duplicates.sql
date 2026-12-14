-- Reinstall the complete evidence-linked Stripe Finance RPC after the later
-- summary-only RPC replacement, and require a matching R12 receipt before
-- excluding an imported provider event as a duplicate.
begin;

do $preflight$
begin
  if to_regclass('public.club_provider_financial_transactions') is null
     or to_regclass('public.club_payments') is null
     or to_regclass('public.club_orders') is null
     or to_regclass('public.club_refunds') is null
     or to_regclass('public.club_stripe_commerce_events') is null
     or to_regclass('public.club_membership_billing_payments') is null
     or to_regclass('public.club_membership_billing_obligations') is null
     or to_regclass('public.club_membership_join_provider_events') is null
     or to_regclass('public.club_stripe_membership_events') is null
     or to_regprocedure('public.club_list_stripe_finance_transactions(uuid,timestamptz,timestamptz,integer)') is null
     or to_regprocedure('public.club_set_provider_finance_classification_override(uuid,uuid,text,text)') is null then
    raise exception 'Recognized Stripe duplicate repair prerequisites are missing';
  end if;
  if not exists(select 1 from information_schema.columns where table_schema='public' and table_name='club_payments' and column_name='status')
     or not exists(select 1 from information_schema.columns where table_schema='public' and table_name='club_payments' and column_name='method')
     or not exists(select 1 from information_schema.columns where table_schema='public' and table_name='club_payments' and column_name='amount_minor')
     or not exists(select 1 from information_schema.columns where table_schema='public' and table_name='club_payments' and column_name='currency')
     or not exists(select 1 from information_schema.columns where table_schema='public' and table_name='club_payments' and column_name='external_reference')
     or not exists(select 1 from information_schema.columns where table_schema='public' and table_name='club_payments' and column_name='stripe_merchant_entity')
     or not exists(select 1 from information_schema.columns where table_schema='public' and table_name='club_provider_financial_transactions' and column_name='r12_duplicate') then
    raise exception 'Recognized Stripe duplicate evidence columns are missing';
  end if;
  if exists (
    select 1 from (values
      ('club_provider_financial_transactions','organisation_id'),
      ('club_provider_financial_transactions','provider_type'),
      ('club_provider_financial_transactions','provider_status'),
      ('club_provider_financial_transactions','event_kind'),
      ('club_provider_financial_transactions','amount_minor'),
      ('club_provider_financial_transactions','gross_minor'),
      ('club_provider_financial_transactions','currency'),
      ('club_provider_financial_transactions','provider_account_key'),
      ('club_provider_financial_transactions','provider_transaction_reference'),
      ('club_provider_financial_transactions','payment_intent_reference'),
      ('club_provider_financial_transactions','invoice_reference'),
      ('club_provider_financial_transactions','charge_reference'),
      ('club_payments','organisation_id'),
      ('club_payments','external_reference'),
      ('club_refunds','organisation_id'),
      ('club_refunds','payment_id'),
      ('club_refunds','amount_minor'),
      ('club_refunds','external_reference'),
      ('club_membership_billing_payments','organisation_id'),
      ('club_membership_billing_payments','obligation_id'),
      ('club_membership_billing_payments','provider_reference'),
      ('club_membership_billing_payments','amount_minor'),
      ('club_membership_billing_payments','currency'),
      ('club_membership_billing_obligations','organisation_id'),
      ('club_membership_billing_obligations','provider_type'),
      ('club_membership_join_provider_events','organisation_id'),
      ('club_membership_join_provider_events','provider_type'),
      ('club_membership_join_provider_events','event_type'),
      ('club_membership_join_provider_events','provider_reference'),
      ('club_membership_join_provider_events','amount_minor'),
      ('club_stripe_membership_events','organisation_id'),
      ('club_stripe_membership_events','event_type'),
      ('club_stripe_membership_events','charge_id'),
      ('club_stripe_membership_events','amount_minor')
    ) as required(table_name,column_name)
    where not exists (
      select 1 from information_schema.columns c
      where c.table_schema='public' and c.table_name=required.table_name and c.column_name=required.column_name
    )
  ) then
    raise exception 'One or more recognized Stripe receipt evidence columns are missing';
  end if;
  if not has_function_privilege('authenticated','public.club_list_stripe_finance_transactions(uuid,timestamptz,timestamptz,integer)','EXECUTE')
     or has_function_privilege('anon','public.club_list_stripe_finance_transactions(uuid,timestamptz,timestamptz,integer)','EXECUTE') then
    raise exception 'Stripe Finance RPC permissions are invalid';
  end if;
end;
$preflight$;

create or replace function public.club_provider_financial_event_has_r12_receipt(
  p_organisation_id uuid,p_provider_transaction_id uuid
) returns boolean
language sql stable security definer set search_path=pg_catalog,public as $$
  select exists (
    select 1 from public.club_provider_financial_transactions t
    where t.id=p_provider_transaction_id and t.organisation_id=p_organisation_id and t.provider_type='stripe'
      and (
        (
          t.event_kind='payment' and t.provider_status='succeeded'
          and exists (
            select 1 from public.club_payments p
            where p.organisation_id=t.organisation_id and p.method='card'
              and p.status in ('paid','partially_refunded','refunded')
              and p.stripe_merchant_entity=t.provider_account_key and p.currency=t.currency
              and p.amount_minor=coalesce(t.gross_minor,t.amount_minor)
              and p.external_reference in (t.provider_transaction_reference,t.payment_intent_reference,t.charge_reference)
          )
        )
        or (
          t.event_kind='refund' and t.provider_status='succeeded'
          and exists (
            select 1 from public.club_refunds r
            join public.club_payments p on p.id=r.payment_id and p.organisation_id=r.organisation_id
            where r.organisation_id=t.organisation_id
              and r.amount_minor=abs(coalesce(t.gross_minor,t.amount_minor))
              and r.external_reference in (t.provider_transaction_reference,t.payment_intent_reference,t.charge_reference)
              and p.method='card' and p.status in ('paid','partially_refunded','refunded')
              and p.stripe_merchant_entity=t.provider_account_key
              and p.external_reference in (t.payment_intent_reference,t.charge_reference,t.provider_transaction_reference)
          )
        )
        or (
          t.event_kind='payment' and t.provider_status='succeeded'
          and exists (
            select 1 from public.club_membership_billing_payments bp
            join public.club_membership_billing_obligations ob on ob.id=bp.obligation_id and ob.organisation_id=bp.organisation_id
            where bp.organisation_id=t.organisation_id and ob.provider_type='stripe'
              and bp.currency=t.currency and bp.amount_minor=coalesce(t.gross_minor,t.amount_minor)
              and bp.provider_reference in (t.provider_transaction_reference,t.payment_intent_reference,t.invoice_reference,t.charge_reference)
          )
        )
        or (
          t.event_kind='payment' and t.provider_status='succeeded'
          and exists (
            select 1 from public.club_membership_join_provider_events je
            where je.organisation_id=t.organisation_id and je.provider_type='stripe' and je.event_type='upfront_confirmed'
              and je.amount_minor=coalesce(t.gross_minor,t.amount_minor)
              and je.provider_reference in (t.provider_transaction_reference,t.payment_intent_reference,t.invoice_reference,t.charge_reference)
          )
        )
        or (
          t.event_kind='refund' and t.provider_status='succeeded'
          and exists (
            select 1 from public.club_stripe_membership_events se
            where se.organisation_id=t.organisation_id and se.event_type='charge_refunded'
              and se.charge_id=t.charge_reference and se.amount_minor=abs(coalesce(t.gross_minor,t.amount_minor))
          )
        )
      )
  );
$$;
alter function public.club_provider_financial_event_has_r12_receipt(uuid,uuid) owner to postgres;
revoke all on function public.club_provider_financial_event_has_r12_receipt(uuid,uuid) from public,anon,authenticated,service_role;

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
        when public.club_provider_financial_event_has_r12_receipt(t.organisation_id,t.id) then 'commerce_duplicate'
        when commerce_link.order_id is not null then 'commerce_unmatched'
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
      public.club_provider_financial_event_has_r12_receipt(t.organisation_id,t.id) as has_commerce_duplicate,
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
      public.club_provider_financial_event_has_r12_receipt(e.organisation_id,e.id) as source_duplicate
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
        from categorized where finance_category in ('unclassified','franchise_unclassified','commerce_unmatched') and not source_duplicate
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

-- Permit manager correction of unmatched imported successful payments only;
-- the database rejects edits when matching R12 payment evidence exists.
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
    and provider_type='stripe' and event_kind='payment' and provider_status='succeeded'
    and not public.club_provider_financial_event_has_r12_receipt(organisation_id,id) for update;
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
alter function public.club_set_provider_finance_classification_override(uuid,uuid,text,text) owner to postgres;
revoke all on function public.club_set_provider_finance_classification_override(uuid,uuid,text,text) from public,anon,authenticated;
grant execute on function public.club_set_provider_finance_classification_override(uuid,uuid,text,text) to authenticated;

do $postflight$
declare v_report text; v_override text; v_report_normalized text; v_override_normalized text;
begin
  v_report:=pg_get_functiondef('public.club_list_stripe_finance_transactions(uuid,timestamptz,timestamptz,integer)'::regprocedure);
  v_override:=pg_get_functiondef('public.club_set_provider_finance_classification_override(uuid,uuid,text,text)'::regprocedure);
  v_report_normalized:=regexp_replace(v_report,'[[:space:]]+','','g');
  v_override_normalized:=regexp_replace(v_override,'[[:space:]]+','','g');
  if position('club_provider_financial_event_has_r12_receipt(e.organisation_id,e.id)' in v_report_normalized)=0
     or position('commerce_unmatched' in v_report_normalized)=0
     or position('coalesce(e.r12_duplicate,false)or' in v_report_normalized)>0
     or position('club_provider_financial_event_has_r12_receipt(organisation_id,id)' in v_override_normalized)=0
     or not has_function_privilege('authenticated','public.club_list_stripe_finance_transactions(uuid,timestamptz,timestamptz,integer)','EXECUTE')
     or has_function_privilege('anon','public.club_list_stripe_finance_transactions(uuid,timestamptz,timestamptz,integer)','EXECUTE')
     or not has_function_privilege('authenticated','public.club_set_provider_finance_classification_override(uuid,uuid,text,text)','EXECUTE')
     or has_function_privilege('anon','public.club_set_provider_finance_classification_override(uuid,uuid,text,text)','EXECUTE') then
    raise exception 'Recognized Stripe duplicate repair postflight failed';
  end if;
end;
$postflight$;

commit;
