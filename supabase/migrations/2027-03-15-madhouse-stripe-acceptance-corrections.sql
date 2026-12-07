-- Isolated Madhouse acceptance corrections. The provider reconciliation RPCs
-- accept only an active Madhouse tenant and an authorised manager; payment
-- recording is driven by verified, account-bound webhook rows.
begin;

do $tenant_scope$
declare
  fn text;
  prod_guard constant text := 'p_organisation_id is distinct from ''fa44592a-1593-4ad3-a621-63a4a4bcbceb''::uuid';
  isolated_guard constant text := 'p_organisation_id is distinct from ''59a3cef9-13ce-4ce3-b231-8011d3c678d4''::uuid';
begin
  fn:=pg_get_functiondef('public.club_import_stripe_financial_batch(uuid,uuid,text,jsonb,text)'::regprocedure);
  if position(prod_guard in fn)=0 and position(isolated_guard in fn)=0
     and (position('p_organisation_id is null' in fn)=0 or position('lower(slug)=''madhouse-gym''' in fn)=0) then
    raise exception 'Stripe financial import tenant guard was not the reviewed restriction';
  end if;
  fn:=replace(replace(fn,prod_guard,'p_organisation_id is null'),isolated_guard,'p_organisation_id is null');
  if position('lower(slug)=''madhouse-gym''' in fn)=0 then
    raise exception 'Stripe financial import no longer checks the active Madhouse tenant';
  end if;
  execute fn;

  fn:=pg_get_functiondef('public.club_link_verified_stripe_customer(uuid,uuid,text,text,uuid,text,text)'::regprocedure);
  if position(prod_guard in fn)=0 and position(isolated_guard in fn)=0
     and (position('p_organisation_id is null' in fn)=0 or position('lower(slug)=''madhouse-gym''' in fn)=0) then
    raise exception 'Stripe customer-link tenant guard was not the reviewed restriction';
  end if;
  fn:=replace(replace(fn,prod_guard,'p_organisation_id is null'),isolated_guard,'p_organisation_id is null');
  fn:=replace(fn,
    'if actor_role is null then raise exception ''Stripe customer identity reconciliation is not permitted'' using errcode=''42501''; end if;',
    'if actor_role is null or not exists(select 1 from public.club_organisations where id=p_organisation_id and active and lower(slug)=''madhouse-gym'') then raise exception ''Stripe customer identity reconciliation is not permitted'' using errcode=''42501''; end if;');
  if position('lower(slug)=''madhouse-gym''' in fn)=0 then
    raise exception 'Stripe customer-link reconciliation is missing the active Madhouse tenant check';
  end if;
  execute fn;

  -- Imported charge evidence enriches a webhook-created membership transaction
  -- by invoice or PaymentIntent. It must not turn that single transaction into
  -- a second row or mark it as an R12 duplicate.
  fn:=pg_get_functiondef('public.club_import_stripe_financial_batch(uuid,uuid,text,jsonb,text)'::regprocedure);
  fn:=replace(fn,
    '      or exists(select 1 from public.club_membership_join_requests j where j.stripe_merchant_entity=p_account_key and j.stripe_payment_intent_id=item->>''payment_intent_reference'')',
    '');
  -- Restrict this correction to rows whose verified PaymentIntent or invoice
  -- belongs to an R12 Madhouse joining request. Other merchant history retains
  -- the existing provider import and R12 commerce deduplication rules.
  fn:=replace(fn,
    '    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext(p_organisation_id::text),pg_catalog.hashtext(p_account_key||'':''||ref));',
    $replacement$
    if kind_value='payment' and exists(select 1 from public.club_membership_join_requests j where j.organisation_id=p_organisation_id
      and j.stripe_merchant_entity=p_account_key and ((nullif(item->>'payment_intent_reference','') is not null and j.stripe_payment_intent_id=item->>'payment_intent_reference')
        or (nullif(item->>'invoice_reference','') is not null and j.stripe_latest_invoice_id=item->>'invoice_reference'))) then
      select * into existing from public.club_provider_financial_transactions t where t.organisation_id=p_organisation_id and t.provider_type='stripe'
        and t.provider_account_key=p_account_key and t.event_kind='payment'
        and ((nullif(item->>'payment_intent_reference','') is not null and t.payment_intent_reference=item->>'payment_intent_reference')
          or (nullif(item->>'invoice_reference','') is not null and t.invoice_reference=item->>'invoice_reference'))
        order by t.provider_created_at nulls last,t.id limit 1 for update;
      if found then
        if existing.amount_minor<>amount_value or existing.currency<>currency_value then raise exception 'Imported Stripe payment conflicts with its webhook financial record' using errcode='23505'; end if;
        update public.club_provider_financial_transactions set provider_status=status_value,provider_status_updated_at=now(),
          provider_created_at=coalesce(provider_created_at,created_value),payment_intent_reference=coalesce(nullif(item->>'payment_intent_reference',''),payment_intent_reference),
          charge_reference=coalesce(nullif(item->>'charge_reference',''),charge_reference),invoice_reference=coalesce(nullif(item->>'invoice_reference',''),invoice_reference),
          balance_transaction_reference=coalesce(nullif(item->>'balance_transaction_reference',''),balance_transaction_reference),
          payout_reference=coalesce(nullif(item->>'payout_reference',''),payout_reference),gross_minor=gross_value,fee_minor=coalesce(fee_value,fee_minor),
          net_minor=coalesce(net_value,net_minor),settlement_status=coalesce(nullif(item->>'settlement_status',''),settlement_status),
          settlement_created_at=coalesce(settlement_value,settlement_created_at),
          provider_metadata=provider_metadata||coalesce(item->'metadata','{}'::jsonb)||jsonb_build_object('financial_snapshot_reconciled',true),
          last_seen_at=now(),source_reason=btrim(p_reason) where id=existing.id;
        deduplicated_count:=deduplicated_count+1; continue;
      end if;
    end if;
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext(p_organisation_id::text),pg_catalog.hashtext(p_account_key||':'||ref));
    $replacement$);
  if position('financial_snapshot_reconciled' in fn)=0 then
    raise exception 'Stripe import could not install webhook transaction enrichment';
  end if;
  execute fn;
end;
$tenant_scope$;

create or replace function public.club_activate_verified_stripe_join(p_request_id uuid)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare r public.club_membership_join_requests%rowtype; p public.club_products%rowtype; m public.club_memberships%rowtype; a public.club_membership_billing_arrangements%rowtype; v_start timestamptz; v_end timestamptz; v_next timestamptz; v_period text;
begin
  if auth.role()<>'service_role' then raise exception 'Stripe activation is not permitted' using errcode='42501'; end if;
  select * into r from public.club_membership_join_requests where id=p_request_id for update;
  if not found then raise exception 'Join request not found' using errcode='P0002'; end if;
  if r.membership_id is not null and not exists(select 1 from public.club_memberships existing where existing.id=r.membership_id and existing.organisation_id=r.organisation_id and existing.product_id=r.product_id and existing.assignment_idempotency_key='join:'||r.id and existing.status='active') then
    raise exception 'Existing join fulfilment does not match the active paid membership' using errcode='23514';
  end if;
  if r.stripe_initial_charge_reversed or r.upfront_payment_state<>'confirmed' or (r.checkout_kind='monthly_recurring' and r.recurring_authority_state<>'confirmed') then return jsonb_build_object('activated',false); end if;
  if r.checkout_kind='monthly_recurring' and (r.stripe_subscription_id is null or r.stripe_customer_id is null or r.stripe_subscription_status not in ('active','trialing')) then return jsonb_build_object('activated',false); end if;
  select * into p from public.club_products where id=r.product_id and organisation_id=r.organisation_id and sellable and archived_at is null;
  if not found then raise exception 'Membership product is unavailable' using errcode='22023'; end if;
  v_start:=coalesce(greatest(r.stripe_initial_payment_event_at,r.stripe_subscription_event_at),r.stripe_initial_payment_event_at,r.stripe_subscription_event_at,now());
  v_end:=case when r.checkout_kind<>'monthly_recurring' and p.duration_days is not null then v_start+make_interval(days=>p.duration_days) end;
  select * into m from public.club_memberships where organisation_id=r.organisation_id and assignment_idempotency_key='join:'||r.id for update;
  if not found then insert into public.club_memberships(organisation_id,product_id,status,starts_at,ends_at,source,assignment_idempotency_key)
    values(r.organisation_id,p.id,'active',v_start,v_end,'purchase','join:'||r.id) returning * into m; end if;
  if r.membership_id is not null and m.id is distinct from r.membership_id then raise exception 'Join request and idempotent membership assignment disagree' using errcode='23514'; end if;
  insert into public.club_membership_holders(id,membership_id,organisation_id,user_id) values(gen_random_uuid(),m.id,r.organisation_id,r.user_id) on conflict do nothing;
  insert into public.club_entitlement_grants(user_id,organisation_id,membership_id,entitlement_key,scope,location_ids,allowance_quantity,allowance_period,discount_percent,discount_period,discount_max_uses,starts_at,ends_at,source)
    select r.user_id,m.organisation_id,m.id,x.entitlement_key,x.scope,coalesce(x.location_ids,'{}'),x.allowance_quantity,x.allowance_period,x.discount_percent,x.discount_period,x.discount_max_uses,m.starts_at,m.ends_at,m.source
    from public.club_product_entitlements x where x.product_id=p.id and not exists(select 1 from public.club_entitlement_grants g where g.membership_id=m.id and g.user_id=r.user_id and g.entitlement_key=x.entitlement_key);
  if r.checkout_kind='monthly_recurring' then
    v_next:=coalesce(r.stripe_current_period_end,public.club_membership_anniversary(v_start,r.billing_anchor_day,1));
    insert into public.club_membership_billing_arrangements(organisation_id,membership_id,user_id,customer_id,provider_type,payment_method_family,provider_customer_reference,provider_subscription_reference,amount_minor,currency,frequency,next_due_at,billing_anchor_day,last_successful_payment_at,provider_authority_state,collection_status,coverage_paid_through_at,initial_paid_through_at)
      values(r.organisation_id,m.id,r.user_id,r.customer_id,'stripe','recurring_card',r.stripe_customer_id,r.stripe_subscription_id,r.first_period_minor,p.currency,'monthly',v_next,r.billing_anchor_day,v_start,'active','ready',v_next,v_next)
      on conflict(organisation_id,membership_id) do update set provider_customer_reference=excluded.provider_customer_reference,provider_subscription_reference=excluded.provider_subscription_reference returning * into a;
    if a.id is null then select * into a from public.club_membership_billing_arrangements where organisation_id=r.organisation_id and membership_id=m.id; end if;
    v_period:=to_char(v_next at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"');
    insert into public.club_membership_billing_obligations(organisation_id,arrangement_id,membership_id,user_id,customer_id,provider_type,payment_method_family,provider_customer_reference,provider_subscription_reference,amount_minor,currency,frequency,next_due_at,period_key,coverage_start_at,coverage_end_at)
      values(r.organisation_id,a.id,m.id,r.user_id,r.customer_id,'stripe','recurring_card',r.stripe_customer_id,r.stripe_subscription_id,r.first_period_minor,p.currency,'monthly',v_next,v_period,v_next,public.club_next_membership_billing_due(v_next,'monthly')) on conflict(arrangement_id,period_key) do nothing;
  end if;
  update public.club_membership_join_requests set membership_id=m.id,status='active',payment_state='confirmed',paid_through_at=coalesce(v_end,v_next),completed_at=coalesce(completed_at,now()),last_activity_at=now(),updated_at=now() where id=r.id returning * into r;
  return to_jsonb(r);
end; $$;
alter function public.club_activate_verified_stripe_join(uuid) owner to postgres;
revoke all on function public.club_activate_verified_stripe_join(uuid) from public,anon,authenticated;
grant execute on function public.club_activate_verified_stripe_join(uuid) to service_role;

create or replace function public.club_record_stripe_join_financial_event(
  p_request_id uuid,p_provider_event_key text,p_merchant_entity text,p_account_id text
) returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare
  r public.club_membership_join_requests%rowtype; e public.club_stripe_membership_events%rowtype;
  paid_e public.club_stripe_membership_events%rowtype; p public.club_products%rowtype;
  a public.club_membership_billing_arrangements%rowtype; o public.club_membership_billing_obligations%rowtype;
  tx public.club_provider_financial_transactions%rowtype; transaction_ref text; initial_payment boolean;
  joining_revenue integer; membership_revenue integer; source_ids jsonb; inserted boolean:=false; source_event_added boolean:=false;
begin
  if auth.role()<>'service_role' or p_merchant_entity<>'madhouse_franchise' or p_account_id !~ '^acct_[A-Za-z0-9]+$' then
    raise exception 'Stripe membership finance event is not permitted' using errcode='42501';
  end if;
  select * into r from public.club_membership_join_requests where id=p_request_id for update;
  if not found or r.stripe_merchant_entity is distinct from p_merchant_entity or r.stripe_account_id is distinct from p_account_id
     or not exists(select 1 from public.club_organisations where id=r.organisation_id and active and lower(slug)='madhouse-gym') then
    raise exception 'Stripe finance event does not match an active Madhouse joining account' using errcode='42501';
  end if;
  select * into e from public.club_stripe_membership_events where provider_event_key=p_provider_event_key and join_request_id=r.id
    and stripe_merchant_entity=p_merchant_entity and stripe_account_id=p_account_id;
  if not found then raise exception 'Stripe finance event is not present in the verified membership event ledger' using errcode='42501'; end if;
  select * into p from public.club_products where id=r.product_id and organisation_id=r.organisation_id;
  if not found then raise exception 'Stripe purchase product is unavailable' using errcode='23503'; end if;

  if e.event_type in ('checkout_paid','invoice_paid') then
    initial_payment:=e.amount_minor=r.upfront_amount_minor and upper(coalesce(e.currency,''))=p.currency
      and (e.event_type='checkout_paid' or e.billing_reason='subscription_create' or r.checkout_kind<>'monthly_recurring');
    if not initial_payment and not (e.event_type='invoice_paid' and r.checkout_kind='monthly_recurring'
      and e.amount_minor=r.first_period_minor and upper(coalesce(e.currency,''))=p.currency) then
      raise exception 'Verified Stripe paid event does not match the joining amount or first recurring amount' using errcode='22023';
    end if;
    joining_revenue:=case when initial_payment then r.joining_fee_minor else 0 end;
    membership_revenue:=e.amount_minor-joining_revenue;
    if membership_revenue<0 or (initial_payment and membership_revenue<>r.first_period_minor) then
      raise exception 'Stripe purchase revenue allocation does not match the saved joining terms' using errcode='23514';
    end if;
    transaction_ref:=coalesce(e.payment_intent_id,e.charge_id,e.invoice_id,e.checkout_session_id,e.provider_event_key);
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext(r.organisation_id::text),pg_catalog.hashtext(p_merchant_entity||':'||coalesce(e.invoice_id,transaction_ref)));
    select * into a from public.club_membership_billing_arrangements where organisation_id=r.organisation_id and membership_id=r.membership_id;
    select * into tx from public.club_provider_financial_transactions where organisation_id=r.organisation_id and provider_type='stripe'
      and provider_account_key=p_merchant_entity and event_kind='payment'
      and (provider_transaction_reference=transaction_ref or (e.invoice_id is not null and invoice_reference=e.invoice_id)
        or (e.payment_intent_id is not null and payment_intent_reference=e.payment_intent_id))
      order by provider_created_at nulls last,id limit 1 for update;
    source_ids:=jsonb_build_array(e.provider_event_key);
    if found then
      if tx.amount_minor<>e.amount_minor or tx.currency<>p.currency then raise exception 'Stripe webhook finance row conflicts with provider payment evidence' using errcode='23505'; end if;
      source_ids:=coalesce(tx.provider_metadata->'source_event_ids','[]'::jsonb);
      if not source_ids @> jsonb_build_array(e.provider_event_key) then source_ids:=source_ids||jsonb_build_array(e.provider_event_key); end if;
      source_event_added:=not (coalesce(tx.provider_metadata->'source_event_ids','[]'::jsonb) @> jsonb_build_array(e.provider_event_key));
      update public.club_provider_financial_transactions set
        provider_customer_reference=coalesce(e.customer_id,r.stripe_customer_id,provider_customer_reference),provider_status='succeeded',
        provider_status_updated_at=e.provider_occurred_at,provider_created_at=coalesce(provider_created_at,e.provider_occurred_at),
        payment_intent_reference=coalesce(e.payment_intent_id,payment_intent_reference),charge_reference=coalesce(e.charge_id,charge_reference),
        invoice_reference=coalesce(e.invoice_id,invoice_reference),gross_minor=e.amount_minor,
        provider_metadata=provider_metadata||jsonb_build_object('source_event_ids',source_ids,'joining_fee_revenue_minor',joining_revenue,
          'membership_period_revenue_minor',membership_revenue,'revenue_allocation_currency',p.currency,'join_request_id',r.id),
        customer_id=coalesce(customer_id,r.customer_id),membership_id=coalesce(membership_id,r.membership_id),arrangement_id=coalesce(arrangement_id,a.id),
        reconciliation_state=case when coalesce(customer_id,r.customer_id) is null then 'unmatched' else 'matched' end,
        r12_duplicate=false,last_seen_at=now(),source_reason='Verified Stripe membership or pass webhook event'
        where id=tx.id returning * into tx;
    else
      insert into public.club_provider_financial_transactions(organisation_id,provider_type,provider_account_key,provider_transaction_reference,
        provider_customer_reference,provider_status,amount_minor,currency,provider_created_at,provider_status_updated_at,event_kind,
        payment_intent_reference,charge_reference,invoice_reference,gross_minor,provider_metadata,source_reason,reconciliation_state,
        customer_id,membership_id,arrangement_id,r12_duplicate)
      values(r.organisation_id,'stripe',p_merchant_entity,transaction_ref,coalesce(e.customer_id,r.stripe_customer_id),'succeeded',e.amount_minor,p.currency,
        e.provider_occurred_at,e.provider_occurred_at,'payment',e.payment_intent_id,e.charge_id,e.invoice_id,e.amount_minor,
        jsonb_build_object('source','verified_stripe_membership_webhook','source_event_ids',source_ids,
          'joining_fee_revenue_minor',joining_revenue,'membership_period_revenue_minor',membership_revenue,
          'revenue_allocation_currency',p.currency,'join_request_id',r.id),
        'Verified Stripe membership or pass webhook event',case when r.customer_id is null then 'unmatched' else 'matched' end,
        r.customer_id,r.membership_id,a.id,false) returning * into tx;
      inserted:=true;
      source_event_added:=true;
    end if;
    if source_event_added then
      insert into public.club_audit_events(organisation_id,action,target_type,target_id,metadata)
      values(r.organisation_id,'stripe.membership_financial_event_recorded','provider_financial_transaction',tx.id,
        jsonb_build_object('join_request_id',r.id,'provider_event_key',e.provider_event_key,'amount_minor',e.amount_minor,
          'currency',p.currency,'joining_fee_revenue_minor',joining_revenue,'membership_period_revenue_minor',membership_revenue,
          'provider_transaction_reference',tx.provider_transaction_reference));
    end if;
  end if;

  -- The joining invoice includes the first membership period. Make that
  -- portion visible on the membership billing subledger once activation has
  -- created the authoritative recurring arrangement. The same invoice/event
  -- uniqueness keys make Checkout and invoice retries idempotent.
  if r.checkout_kind='monthly_recurring' and r.membership_id is not null then
    select * into paid_e from public.club_stripe_membership_events where join_request_id=r.id and event_type='invoice_paid'
      and billing_reason='subscription_create' and amount_minor=r.upfront_amount_minor and upper(currency)=p.currency
      order by provider_occurred_at desc limit 1;
    if found then
      select * into a from public.club_membership_billing_arrangements where organisation_id=r.organisation_id and membership_id=r.membership_id;
      if a.id is not null then
        insert into public.club_membership_billing_obligations(organisation_id,arrangement_id,membership_id,user_id,customer_id,provider_type,
          payment_method_family,provider_customer_reference,provider_subscription_reference,amount_minor,currency,frequency,next_due_at,
          period_key,state,last_paid_at,last_payment_reference,coverage_start_at,coverage_end_at)
        values(r.organisation_id,a.id,r.membership_id,r.user_id,r.customer_id,'stripe','recurring_card',r.stripe_customer_id,
          r.stripe_subscription_id,r.first_period_minor,p.currency,'monthly',coalesce(paid_e.period_start,paid_e.provider_occurred_at),
          to_char(coalesce(paid_e.period_start,paid_e.provider_occurred_at) at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
          'paid',paid_e.provider_occurred_at,coalesce(paid_e.invoice_id,paid_e.payment_intent_id),
          coalesce(paid_e.period_start,paid_e.provider_occurred_at),coalesce(paid_e.period_end,r.paid_through_at))
          on conflict(arrangement_id,period_key) do nothing returning * into o;
        if o.id is null then select * into o from public.club_membership_billing_obligations where arrangement_id=a.id
          and coverage_start_at=coalesce(paid_e.period_start,paid_e.provider_occurred_at) order by created_at limit 1; end if;
        if o.id is not null then
          insert into public.club_membership_billing_payments(organisation_id,obligation_id,amount_minor,currency,provider_reference,provider_event_key,occurred_at,billing_period_start,billing_period_end)
          values(r.organisation_id,o.id,r.first_period_minor,p.currency,coalesce(paid_e.invoice_id,paid_e.payment_intent_id),paid_e.provider_event_key,
            paid_e.provider_occurred_at,coalesce(paid_e.period_start,paid_e.provider_occurred_at)::date,
            (coalesce(paid_e.period_end,r.paid_through_at)::date-1)) on conflict do nothing;
        end if;
      end if;
    end if;
  end if;
  return jsonb_build_object('recorded',inserted or tx.id is not null,'inserted',inserted,
    'provider_transaction_id',tx.id,'membership_id',r.membership_id,'joining_fee_revenue_minor',joining_revenue,
    'membership_period_revenue_minor',membership_revenue);
end; $$;

alter function public.club_record_stripe_join_financial_event(uuid,text,text,text) owner to postgres;
revoke all on function public.club_record_stripe_join_financial_event(uuid,text,text,text) from public,anon,authenticated;
grant execute on function public.club_record_stripe_join_financial_event(uuid,text,text,text) to service_role;

commit;
