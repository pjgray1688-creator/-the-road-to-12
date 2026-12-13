-- Production-safe Madhouse joining and Stripe fulfilment successor.
-- Audit, period-boundary, and canonical replay corrections are integrated
-- directly in the complete function definitions. No Launch Testing rows are deleted.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '240s';
select pg_advisory_xact_lock(hashtextextended('r12-production-madhouse-joining-finance-successor', 0));
do $preflight$
begin
  if to_regclass('public.club_membership_join_requests') is null
     or to_regclass('public.club_stripe_membership_events') is null
     or to_regclass('public.club_provider_financial_transactions') is null
     or to_regclass('public.club_membership_billing_obligations') is null
     or to_regclass('public.club_membership_billing_payments') is null
     or to_regclass('public.club_product_entitlements') is null
     or to_regprocedure('public.club_import_stripe_financial_batch(uuid,uuid,text,jsonb,text)') is null
     or to_regprocedure('public.club_link_verified_stripe_customer(uuid,uuid,text,text,uuid,text,text)') is null
     or to_regprocedure('public.club_start_membership_joining_optional_home_location(uuid,uuid,uuid,text,text,text,text,date,text,text,text,text,text,text,boolean,boolean,boolean,text,text)') is null
     or not exists(select 1 from public.club_organisations where id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid and active and lower(slug)='madhouse-gym') then
    raise exception 'Production Madhouse joining prerequisites are absent';
  end if;
end;
$preflight$;
-- The historical function selected a composite product as one scalar, which PostgreSQL tried to cast to the product UUID field. Expand the row into the rowtype fields.
create or replace function public.club_start_membership_joining(
  p_organisation_id uuid,p_product_id uuid,p_location_id uuid,p_first_name text,p_last_name text,
  p_email text,p_phone text,p_date_of_birth date,p_address_line_1 text,p_address_line_2 text,
  p_town_city text,p_postcode text,p_emergency_name text,p_emergency_phone text,
  p_terms_accepted boolean,p_privacy_accepted boolean,p_marketing_consent boolean,
  p_payment_method text,p_idempotency_key text
) returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare
  v_user uuid:=auth.uid(); v_auth record; v_customer public.club_customers%rowtype;
  v_product public.club_products%rowtype; v_request public.club_membership_join_requests%rowtype;
  v_status text; v_payment_state text; v_method text; v_checkout text; v_slug text;
  v_joining_fee integer:=0; v_first_period integer:=0; v_upfront integer:=0; v_fee_configured boolean:=false;
begin
  if v_user is null then raise exception 'Sign in to start joining' using errcode='42501'; end if;
  select lower(btrim(email)) email,email_confirmed_at into v_auth from auth.users where id=v_user;
  if v_auth.email_confirmed_at is null then raise exception 'Confirm your email before joining' using errcode='42501'; end if;
  if v_auth.email is distinct from lower(btrim(p_email)) then raise exception 'Joining email must match the signed-in account' using errcode='42501'; end if;
  if nullif(btrim(p_first_name),'') is null or nullif(btrim(p_last_name),'') is null or nullif(btrim(p_phone),'') is null
    or (p_date_of_birth is not null and p_date_of_birth>=current_date) or nullif(btrim(p_address_line_1),'') is null
    or nullif(btrim(p_postcode),'') is null or nullif(btrim(p_emergency_name),'') is null
    or nullif(btrim(p_emergency_phone),'') is null or not coalesce(p_terms_accepted,false)
    or not coalesce(p_privacy_accepted,false) or nullif(btrim(p_idempotency_key),'') is null then
    raise exception 'Joining details are incomplete' using errcode='22023';
  end if;
  if not exists(select 1 from public.club_locations where id=p_location_id and organisation_id=p_organisation_id and active) then raise exception 'Venue is unavailable' using errcode='22023'; end if;
  select p.* into v_product from public.club_products p join public.club_organisations o on o.id=p.organisation_id
    where p.id=p_product_id and p.organisation_id=p_organisation_id and p.kind='membership' and p.sellable and p.archived_at is null and o.active and o.member_joinable;
  select slug into v_slug from public.club_organisations where id=v_product.organisation_id;
  if not found then raise exception 'Membership product is unavailable' using errcode='22023'; end if;
  v_checkout:=case when v_product.price_minor=0 then 'free' when v_product.billing='recurring' then 'monthly_recurring'
    when v_product.duration_days=1 then 'day_pass' when v_product.duration_days=7 then 'week_pass'
    when v_product.duration_days>=365 then 'annual_one_off' else 'one_off' end;
  if v_checkout='monthly_recurring' then
    select coalesce(sum(amount_minor),0)::integer,count(*)>0 into v_joining_fee,v_fee_configured from public.club_membership_initial_charges
      where organisation_id=p_organisation_id and product_id=v_product.id and charge_type='joining_fee' and required and active;
    if v_slug='madhouse-gym' and not v_fee_configured then raise exception 'Monthly joining fee is not configured' using errcode='55000'; end if;
  end if;
  v_first_period:=case when v_product.price_minor=0 then 0 else v_product.price_minor end;
  v_upfront:=v_joining_fee+v_first_period;
  v_method:=case when v_checkout='free' then 'none'
    when v_checkout='monthly_recurring' and v_slug='madhouse-gym' then 'card'
    when v_checkout='monthly_recurring' then 'card_and_direct_debit'
    when v_slug='madhouse-gym' then 'card' else coalesce(nullif(p_payment_method,''),'card') end;
  if v_method not in ('none','card','direct_debit','card_and_direct_debit','staff_manual') then raise exception 'Choose a valid payment route' using errcode='22023'; end if;
  select * into v_customer from public.club_customers where organisation_id=p_organisation_id and user_id=v_user for update;
  if not found then
    if exists(select 1 from public.club_customers where organisation_id=p_organisation_id and lower(btrim(email))=v_auth.email and user_id is distinct from v_user) then raise exception 'An existing member record matches this email; claim it instead' using errcode='23505'; end if;
    insert into public.club_customers(organisation_id,user_id,display_name,email,phone,status)
      values(p_organisation_id,v_user,btrim(p_first_name)||' '||btrim(p_last_name),v_auth.email,btrim(p_phone),'customer') returning * into v_customer;
  end if;
  update public.club_customers set display_name=btrim(p_first_name)||' '||btrim(p_last_name),email=v_auth.email,phone=btrim(p_phone),
    first_name=btrim(p_first_name),last_name=btrim(p_last_name),date_of_birth=coalesce(p_date_of_birth,date_of_birth),address_line_1=btrim(p_address_line_1),
    address_line_2=nullif(btrim(p_address_line_2),''),town_city=nullif(btrim(p_town_city),''),postcode=upper(btrim(p_postcode)),
    emergency_contact_name=btrim(p_emergency_name),emergency_contact_phone=btrim(p_emergency_phone),
    terms_accepted_at=coalesce(terms_accepted_at,now()),privacy_accepted_at=coalesce(privacy_accepted_at,now()),
    marketing_consent=coalesce(p_marketing_consent,false),marketing_consent_at=case when p_marketing_consent then now() else null end,updated_at=now()
    where id=v_customer.id returning * into v_customer;
  insert into public.profiles(id,email,display_name,first_name,last_name) values(v_user,v_auth.email,v_customer.display_name,btrim(p_first_name),btrim(p_last_name))
    on conflict(id) do update set email=excluded.email,display_name=excluded.display_name,first_name=excluded.first_name,last_name=excluded.last_name;
  insert into public.club_members(organisation_id,user_id,role,active,preferred_location_id) values(p_organisation_id,v_user,'member',true,p_location_id)
    on conflict(organisation_id,user_id) do update set active=true,preferred_location_id=excluded.preferred_location_id;
  select * into v_request from public.club_membership_join_requests where organisation_id=p_organisation_id and user_id=v_user and status not in ('completed','cancelled') for update;
  v_status:=case when v_checkout='free' then 'ready_to_activate' when v_method='staff_manual' then 'staff_review' else 'payment_required' end;
  v_payment_state:=case when v_checkout='free' then 'not_required' when v_method='staff_manual' then 'pending' else 'unavailable' end;
  if found then
    update public.club_membership_join_requests set customer_id=v_customer.id,product_id=v_product.id,location_id=p_location_id,status=v_status,
      payment_method=v_method,payment_state=v_payment_state,payment_provider=case when v_method in ('card','card_and_direct_debit') then 'stripe' when v_method='direct_debit' then 'gocardless' end,
      checkout_kind=v_checkout,joining_fee_minor=v_joining_fee,first_period_minor=v_first_period,upfront_amount_minor=v_upfront,
      upfront_provider=case when v_checkout='free' then null else 'stripe' end,upfront_payment_state=case when v_checkout='free' then 'not_required' else 'unavailable' end,
      recurring_provider=case when v_checkout='monthly_recurring' then case when v_slug='madhouse-gym' then 'stripe' else 'gocardless' end end,
      recurring_authority_state=case when v_checkout='monthly_recurring' then 'unavailable' else 'not_required' end,
      billing_anchor_day=case when v_checkout='monthly_recurring' then extract(day from current_date)::integer end,
      paid_through_at=null,payment_failure_reason=null,last_activity_at=now(),reminder_eligible_at=case when v_upfront>0 then now()+interval '24 hours' end,updated_at=now()
      where id=v_request.id returning * into v_request;
  else
    insert into public.club_membership_join_requests(organisation_id,user_id,customer_id,product_id,location_id,status,idempotency_key,payment_method,payment_state,payment_provider,last_activity_at,reminder_eligible_at,
      checkout_kind,joining_fee_minor,first_period_minor,upfront_amount_minor,upfront_provider,upfront_payment_state,recurring_provider,recurring_authority_state,billing_anchor_day)
    values(p_organisation_id,v_user,v_customer.id,v_product.id,p_location_id,v_status,btrim(p_idempotency_key),v_method,v_payment_state,
      case when v_method in ('card','card_and_direct_debit') then 'stripe' when v_method='direct_debit' then 'gocardless' end,now(),case when v_upfront>0 then now()+interval '24 hours' end,
      v_checkout,v_joining_fee,v_first_period,v_upfront,case when v_checkout='free' then null else 'stripe' end,case when v_checkout='free' then 'not_required' else 'unavailable' end,
      case when v_checkout='monthly_recurring' then case when v_slug='madhouse-gym' then 'stripe' else 'gocardless' end end,
      case when v_checkout='monthly_recurring' then 'unavailable' else 'not_required' end,
      case when v_checkout='monthly_recurring' then extract(day from current_date)::integer end) returning * into v_request;
  end if;
  insert into public.club_member_notification_intents(organisation_id,user_id,join_request_id,category,template_key,state,idempotency_key,not_before)
    values(p_organisation_id,v_user,v_request.id,case when v_upfront>0 then 'billing' else 'member_service' end,'join_incomplete','unavailable','join-reminder:'||v_request.id,coalesce(v_request.reminder_eligible_at,now()+interval '24 hours'))
    on conflict(organisation_id,idempotency_key) do nothing;
  return jsonb_build_object('request',to_jsonb(v_request),'customer',to_jsonb(v_customer),'product',to_jsonb(v_product));
end; $$;
revoke all on function public.club_start_membership_joining(uuid,uuid,uuid,text,text,text,text,date,text,text,text,text,text,text,boolean,boolean,boolean,text,text) from public,anon,authenticated;
grant execute on function public.club_start_membership_joining(uuid,uuid,uuid,text,text,text,text,date,text,text,text,text,text,text,boolean,boolean,boolean,text,text) to authenticated;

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
  update public.club_entitlement_grants g set scope=x.scope,location_ids=coalesce(x.location_ids,'{}'),allowance_quantity=x.allowance_quantity,
    allowance_period=x.allowance_period,discount_percent=x.discount_percent,discount_period=x.discount_period,discount_max_uses=x.discount_max_uses,
    starts_at=m.starts_at,ends_at=m.ends_at
    from public.club_product_entitlements x where x.product_id=p.id and g.membership_id=m.id and g.user_id=r.user_id
      and g.entitlement_key=x.entitlement_key and g.source=m.source;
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
    if source_event_added and auth.uid() is not null then
      insert into public.club_audit_events(organisation_id,actor_user_id,action,target_type,target_id,metadata)
      values(r.organisation_id,auth.uid(),'stripe.membership_financial_event_recorded','provider_financial_transaction',tx.id,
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
        select * into o from public.club_membership_billing_obligations where arrangement_id=a.id and state='paid'
          and last_payment_reference=coalesce(paid_e.invoice_id,paid_e.payment_intent_id) order by created_at limit 1 for update;
        if o.id is null then
          insert into public.club_membership_billing_obligations(organisation_id,arrangement_id,membership_id,user_id,customer_id,provider_type,
            payment_method_family,provider_customer_reference,provider_subscription_reference,amount_minor,currency,frequency,next_due_at,
            period_key,state,last_paid_at,last_payment_reference,coverage_start_at,coverage_end_at)
          values(r.organisation_id,a.id,r.membership_id,r.user_id,r.customer_id,'stripe','recurring_card',r.stripe_customer_id,
            r.stripe_subscription_id,r.first_period_minor,p.currency,'monthly',coalesce(paid_e.period_start,paid_e.provider_occurred_at),
            to_char(coalesce(paid_e.period_start,paid_e.provider_occurred_at) at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
            'paid',paid_e.provider_occurred_at,coalesce(paid_e.invoice_id,paid_e.payment_intent_id),
            coalesce(paid_e.period_start,paid_e.provider_occurred_at),
            case when paid_e.period_end>coalesce(paid_e.period_start,paid_e.provider_occurred_at) then paid_e.period_end else r.paid_through_at end)
            on conflict(arrangement_id,period_key) do nothing returning * into o;
        end if;
        if o.id is null then select * into o from public.club_membership_billing_obligations where arrangement_id=a.id
          and coverage_start_at=coalesce(paid_e.period_start,paid_e.provider_occurred_at) order by created_at limit 1; end if;
        if o.id is not null then
          insert into public.club_membership_billing_payments(organisation_id,obligation_id,amount_minor,currency,provider_reference,provider_event_key,occurred_at,billing_period_start,billing_period_end)
          values(r.organisation_id,o.id,r.first_period_minor,p.currency,coalesce(paid_e.invoice_id,paid_e.payment_intent_id),paid_e.provider_event_key,
            paid_e.provider_occurred_at,coalesce(paid_e.period_start,paid_e.provider_occurred_at)::date,
            ((case when paid_e.period_end>coalesce(paid_e.period_start,paid_e.provider_occurred_at) then paid_e.period_end else r.paid_through_at end)::date-1)) on conflict do nothing;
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

-- Preserve the installed promotion-aware optional-home-location RPC. Rewrite
-- only its annual Madhouse joining-fee calculation and obsolete configured-fee
-- guard. Monthly promotion date checks, offer evaluation and saved snapshots
-- remain exactly as they were in the installed function definition.
do $annual_fee_correction$
declare fn regprocedure; definition text; annual_position integer; annual_tail text; corrected_tail text; compact text;
begin
  fn:=to_regprocedure('public.club_start_membership_joining_optional_home_location(uuid,uuid,uuid,text,text,text,text,date,text,text,text,text,text,text,boolean,boolean,boolean,text,text)');
  if fn is null then raise exception 'Optional-home-location joining RPC is missing'; end if;
  select pg_get_functiondef(fn) into definition;
  annual_position:=strpos(lower(definition),'if r.checkout_kind=''annual_one_off''');
  if annual_position=0 then raise exception 'Annual checkout branch is missing from optional-home-location RPC'; end if;
  annual_tail:=substring(definition from annual_position);
  corrected_tail:=regexp_replace(
    annual_tail,
    $pattern$select[[:space:]]+coalesce\(sum\(amount_minor\),0\)::integer,count\(\*\)>0[[:space:]]+into[[:space:]]+v_joining_fee,v_fee_configured[[:space:]]+from[[:space:]]+public\.club_membership_initial_charges[[:space:]]+where[[:space:]]+organisation_id=p_organisation_id[[:space:]]+and[[:space:]]+product_id=p_product_id[[:space:]]+and[[:space:]]+charge_type='joining_fee'[[:space:]]+and[[:space:]]+required[[:space:]]+and[[:space:]]+active;$pattern$,
    'v_joining_fee:=0; v_fee_configured:=false;',
    'i'
  );
  corrected_tail:=regexp_replace(
    corrected_tail,
    $pattern$if[[:space:]]+not[[:space:]]+v_fee_configured[[:space:]]+then[[:space:]]+raise[[:space:]]+exception[[:space:]]+'Annual Madhouse joining fee is not configured'[[:space:]]+using[[:space:]]+errcode='55000';[[:space:]]+end[[:space:]]+if;$pattern$,
    '',
    'i'
  );
  compact:=regexp_replace(lower(corrected_tail),'[[:space:]]+','','g');
  if compact !~ 'v_joining_fee(:=|=)0;v_fee_configured(:=|=)false;'
     or position('annual madhouse joining fee is not configured' in lower(corrected_tail))>0 then
    raise exception 'Could not safely correct the annual fee branch without replacing promotion-aware joining logic';
  end if;
  if corrected_tail is distinct from annual_tail then
    execute substring(definition from 1 for annual_position-1)||corrected_tail;
  end if;
end;
$annual_fee_correction$;

-- Saved annual requests cannot be repriced on retry. Inspect snapshot JSON
-- recursively without binding to one version-specific snapshot object shape.
create or replace function public.club_madhouse_annual_offer_snapshot_inconsistent(p_snapshot jsonb,p_first_period_minor integer)
returns boolean language sql immutable set search_path=pg_catalog,public as $$
  with recursive nodes(value) as (
    select coalesce(p_snapshot,'{}'::jsonb)
    union all
    select child.value from nodes n cross join lateral (
      select e.value from jsonb_each(case when jsonb_typeof(n.value)='object' then n.value else '{}'::jsonb end) e
      union all
      select a.value from jsonb_array_elements(case when jsonb_typeof(n.value)='array' then n.value else '[]'::jsonb end) a
    ) child
  ), fields as (
    select e.key,e.value from nodes n
    cross join lateral jsonb_each(case when jsonb_typeof(n.value)='object' then n.value else '{}'::jsonb end) e
  )
  select exists(select 1 from fields f where
    (f.key in ('joining_fee_minor','joiningFeeMinor') and case
      when f.value::text ~ '^([0-9]+|"[0-9]+")$' then trim(both '"' from f.value::text)::numeric<>0 else true end)
    or (f.key in ('upfront_amount_minor','upfrontAmountMinor','first_period_minor','firstPeriodMinor') and case
      when f.value::text ~ '^([0-9]+|"[0-9]+")$'
        then trim(both '"' from f.value::text)::numeric<>p_first_period_minor else true end));
$$;
revoke all on function public.club_madhouse_annual_offer_snapshot_inconsistent(jsonb,integer) from public,anon,authenticated;

create or replace function public.club_guard_madhouse_annual_join_terms()
returns trigger language plpgsql security definer set search_path=pg_catalog,public as $$
declare old_row jsonb; new_row jsonb; snapshot_key text; snapshot_value jsonb;
begin
  if not exists(select 1 from public.club_organisations o where o.id=new.organisation_id and o.slug='madhouse-gym')
     then return new; end if;
  new_row:=to_jsonb(new);
  if tg_op='UPDATE' and old.checkout_kind='annual_one_off' and old.organisation_id=new.organisation_id then
    if old.joining_fee_minor is distinct from 0
       or old.upfront_amount_minor is distinct from old.first_period_minor then
      raise exception 'Existing Madhouse annual attempt has different saved payment terms; create a reviewed new attempt' using errcode='40001';
    end if;
    old_row:=to_jsonb(old);
    for snapshot_key in select e.key from jsonb_each(new_row) e
      where e.key ~* '((offer|promotion|promo).*snapshot|snapshot.*(offer|promotion|promo))' loop
      if old_row->snapshot_key is distinct from new_row->snapshot_key then
        raise exception 'Existing Madhouse annual offer snapshot cannot be changed during retry' using errcode='40001';
      end if;
    end loop;
  end if;
  if new.checkout_kind is distinct from 'annual_one_off' then return new; end if;
  if new.joining_fee_minor is distinct from 0
     or new.upfront_amount_minor is distinct from new.first_period_minor then
    raise exception 'Madhouse annual joining must retain the agreed zero joining fee and original upfront amount' using errcode='40001';
  end if;
  for snapshot_key,snapshot_value in select e.key,e.value from jsonb_each(new_row) e
    where e.key ~* '((offer|promotion|promo).*snapshot|snapshot.*(offer|promotion|promo))' loop
    if public.club_madhouse_annual_offer_snapshot_inconsistent(snapshot_value,new.first_period_minor) then
      raise exception 'Saved Madhouse annual offer snapshot conflicts with the agreed payment terms' using errcode='40001';
    end if;
  end loop;
  return new;
end;
$$;
revoke all on function public.club_guard_madhouse_annual_join_terms() from public,anon,authenticated;
drop trigger if exists club_guard_madhouse_annual_join_terms on public.club_membership_join_requests;
create trigger club_guard_madhouse_annual_join_terms before insert or update on public.club_membership_join_requests
for each row execute function public.club_guard_madhouse_annual_join_terms();

do $postflight$
declare v_definition text; v_compact text;
begin
  if to_regprocedure('public.club_start_membership_joining(uuid,uuid,uuid,text,text,text,text,date,text,text,text,text,text,text,boolean,boolean,boolean,text,text)') is null
     or to_regprocedure('public.club_activate_verified_stripe_join(uuid)') is null
     or to_regprocedure('public.club_record_stripe_join_financial_event(uuid,text,text,text)') is null then
    raise exception 'Joining/Stripe finance signatures failed postflight';
  end if;
  v_definition:=pg_get_functiondef('public.club_start_membership_joining(uuid,uuid,uuid,text,text,text,text,date,text,text,text,text,text,text,boolean,boolean,boolean,text,text)'::regprocedure);
  if position('v_slug=''madhouse-gym'' then ''card''' in v_definition)=0
     or position('v_checkout=''monthly_recurring'' then ''card_and_direct_debit''' in v_definition)=0
     or position('terms_accepted_at=coalesce(terms_accepted_at,now())' in v_definition)=0
     or position('then ''stripe'' else ''gocardless'' end end' in v_definition)=0 then
    raise exception 'Joining terms timestamp or Madhouse/other-tenant monthly payment routing is incorrect';
  end if;
  v_definition:=pg_get_functiondef('public.club_start_membership_joining_optional_home_location(uuid,uuid,uuid,text,text,text,text,date,text,text,text,text,text,text,boolean,boolean,boolean,text,text)'::regprocedure);
  v_compact:=regexp_replace(lower(v_definition),'[[:space:]]+','','g');
  if v_compact !~ 'v_joining_fee(:=|=)0;v_fee_configured(:=|=)false;'
     or v_definition !~* 'promotion|offer'
     or not exists(select 1 from pg_trigger where tgrelid='public.club_membership_join_requests'::regclass
       and tgname='club_guard_madhouse_annual_join_terms' and not tgisinternal) then
    raise exception 'Annual fee correction, promotion preservation or saved-term guard failed';
  end if;
  v_definition:=pg_get_functiondef('public.club_record_stripe_join_financial_event(uuid,text,text,text)'::regprocedure);
  if position('source_event_added and auth.uid() is not null' in v_definition)=0
     or position('actor_user_id' in v_definition)=0
     or position('financial_snapshot_reconciled' in pg_get_functiondef('public.club_import_stripe_financial_batch(uuid,uuid,text,jsonb,text)'::regprocedure))=0
     or position('last_payment_reference=coalesce(paid_e.invoice_id,paid_e.payment_intent_id)' in v_definition)=0
     or position('paid_e.period_end>coalesce(paid_e.period_start,paid_e.provider_occurred_at)' in v_definition)=0 then
    raise exception 'Stripe finance audit, reconciliation, period, or replay checks failed';
  end if;
  if has_function_privilege('anon','public.club_record_stripe_join_financial_event(uuid,text,text,text)','execute')
     or has_function_privilege('authenticated','public.club_record_stripe_join_financial_event(uuid,text,text,text)','execute')
     or not has_function_privilege('service_role','public.club_record_stripe_join_financial_event(uuid,text,text,text)','execute') then
    raise exception 'Stripe join-finance RPC is not service-role-only';
  end if;
end;
$postflight$;
commit;
