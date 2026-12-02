-- Reuse the customer created by an earlier Checkout attempt for the same
-- authenticated join request. This creates no Stripe resources and changes no
-- membership, payment, subscription, or entitlement records.
begin;

do $$
begin
  if to_regprocedure('public.club_prepare_stripe_membership_attempt(uuid,text)') is null then
    raise exception 'The reviewed Stripe membership preparation function is missing';
  end if;
  if not exists (
    select 1 from information_schema.columns
    where table_schema='public' and table_name='club_membership_join_requests'
      and column_name in ('stripe_customer_id','stripe_account_id')
    group by table_schema,table_name having count(*)=2
  ) then raise exception 'Stripe customer/account reference columns are missing'; end if;
end;
$$;

create or replace function public.club_prepare_stripe_membership_attempt(p_request_id uuid,p_replace_reference text default null)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare r public.club_membership_join_requests%rowtype; c public.club_customers%rowtype; p public.club_products%rowtype; o public.club_organisations%rowtype;
  existing_customer_count integer; existing_stripe_customer text; existing_account_id text;
begin
  if auth.uid() is null then raise exception 'Authentication required' using errcode='42501'; end if;
  select * into r from public.club_membership_join_requests where id=p_request_id and user_id=auth.uid() for update;
  if not found or r.membership_id is not null or r.status in ('active','completed','cancelled') then raise exception 'Joining attempt is not available' using errcode='42501'; end if;
  select * into p from public.club_products where id=r.product_id and organisation_id=r.organisation_id and sellable and archived_at is null;
  select * into c from public.club_customers where id=r.customer_id and organisation_id=r.organisation_id;
  select * into o from public.club_organisations where id=r.organisation_id and active and member_joinable;
  if p.id is null or p.kind<>'membership' or c.id is null or o.id is null or r.upfront_amount_minor<=0 then
    raise exception 'Only a valid gym membership can use Franchise Stripe checkout' using errcode='22023';
  end if;
  if r.checkout_kind='monthly_recurring' and (o.slug<>'madhouse-gym' or r.recurring_provider<>'stripe') then raise exception 'Stripe subscription is not available for this join' using errcode='22023'; end if;
  if r.upfront_payment_state='confirmed' and (r.checkout_kind<>'monthly_recurring' or r.recurring_authority_state='confirmed') then raise exception 'Stripe checkout is not required' using errcode='22023'; end if;
  -- Reuse only a Customer reference tied to this exact Club customer UUID and
  -- this exact Franchise Stripe account. Multiple prior mappings are an
  -- exception; never resolve them by email or display name.
  if r.stripe_customer_id is null then
    select count(distinct (prior.stripe_account_id,prior.stripe_customer_id))
      into existing_customer_count
      from public.club_membership_join_requests prior
      where prior.organisation_id=r.organisation_id and prior.customer_id=r.customer_id
        and prior.user_id=auth.uid() and prior.membership_id is not null
        and prior.stripe_merchant_entity='madhouse_franchise'
        and prior.stripe_account_id is not null and prior.stripe_customer_id ~ '^cus_[A-Za-z0-9]+$';
    if existing_customer_count>1 then raise exception 'Several Franchise Stripe customers are mapped to this R12 customer; manual review is required' using errcode='23514'; end if;
    if existing_customer_count=1 then
      select prior.stripe_customer_id,prior.stripe_account_id into existing_stripe_customer,existing_account_id
        from public.club_membership_join_requests prior
        where prior.organisation_id=r.organisation_id and prior.customer_id=r.customer_id
          and prior.user_id=auth.uid() and prior.membership_id is not null
          and prior.stripe_merchant_entity='madhouse_franchise'
          and prior.stripe_account_id is not null and prior.stripe_customer_id ~ '^cus_[A-Za-z0-9]+$'
        order by prior.updated_at desc limit 1;
      update public.club_membership_join_requests set stripe_customer_id=existing_stripe_customer,
        stripe_account_id=existing_account_id,stripe_merchant_entity='madhouse_franchise'
        where id=r.id returning * into r;
    end if;
  end if;
  if p_replace_reference is not null then
    if r.stripe_checkout_session_id is distinct from p_replace_reference then raise exception 'Stripe checkout changed; resume the current attempt' using errcode='40001'; end if;
    -- Keep the same Stripe Customer, but clear only resources belonging to the
    -- expired Checkout attempt. The account binding is immutable in its RPC.
    update public.club_membership_join_requests set stripe_checkout_session_id=null,stripe_payment_intent_id=null,
      stripe_subscription_id=null,stripe_subscription_status=null,stripe_latest_invoice_id=null,
      stripe_checkout_generation=stripe_checkout_generation+1,upfront_payment_state='pending',
      recurring_authority_state=case when checkout_kind='monthly_recurring' then 'pending' else recurring_authority_state end where id=r.id;
  elsif r.stripe_checkout_generation=0 then
    update public.club_membership_join_requests set stripe_checkout_generation=1 where id=r.id;
  end if;
  update public.club_membership_join_requests set upfront_payment_state=case when upfront_payment_state='confirmed' then 'confirmed' else 'pending' end,
    recurring_authority_state=case when checkout_kind='monthly_recurring' and recurring_authority_state<>'confirmed' then 'pending' else recurring_authority_state end,
    payment_state='pending',status='payment_pending',payment_failure_reason=null,last_activity_at=now(),updated_at=now() where id=r.id returning * into r;
  return jsonb_build_object('id',r.id,'membership_product_id',p.id,'organisation_slug',o.slug,'product_name',p.name,'currency',p.currency,'email',c.email,
    'checkout_kind',r.checkout_kind,'joining_fee_minor',r.joining_fee_minor,'first_period_minor',r.first_period_minor,
    'upfront_amount_minor',r.upfront_amount_minor,'stripe_checkout_session_id',r.stripe_checkout_session_id,
    'stripe_checkout_generation',r.stripe_checkout_generation,'stripe_customer_id',r.stripe_customer_id,
    'stripe_account_id',r.stripe_account_id,'upfront_payment_state',r.upfront_payment_state,
    'recurring_authority_state',r.recurring_authority_state);
end; $$;

do $$
declare f record; definition text;
begin
  select p.proowner,p.prosecdef,p.proconfig,pg_get_userbyid(p.proowner) owner_name
  into f from pg_proc p where p.oid=to_regprocedure('public.club_prepare_stripe_membership_attempt(uuid,text)');
  definition:=pg_get_functiondef(to_regprocedure('public.club_prepare_stripe_membership_attempt(uuid,text)'));
  if not f.prosecdef or f.owner_name<>'postgres' or not ('search_path=pg_catalog, public'=any(f.proconfig))
     or definition not like '%stripe_customer_id%' or definition not like '%stripe_account_id%'
     or definition like '%stripe_customer_id=null%' then
    raise exception 'Stripe join customer reuse function postflight failed';
  end if;
  if not has_function_privilege('authenticated','public.club_prepare_stripe_membership_attempt(uuid,text)','EXECUTE')
     or has_function_privilege('anon','public.club_prepare_stripe_membership_attempt(uuid,text)','EXECUTE') then
    raise exception 'Stripe join preparation grants changed unexpectedly';
  end if;
end;
$$;

commit;
