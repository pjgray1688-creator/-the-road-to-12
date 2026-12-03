-- Audited product classification correction and exact-session payment recovery.
-- Recovery delegates settlement and all order effects to the established,
-- transactional capture primitive. No provider calls occur in this migration.
begin;

create or replace function public.club_set_product_reporting_category_secure(
  p_organisation_id uuid,p_product_id uuid,p_reporting_category text,p_reason text,
  p_apply_to_existing_order_lines boolean,p_order_id uuid default null
) returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare old_category text; changed_lines integer:=0; actor_role text;
begin
  if auth.uid() is null or not public.club_capability_allowed(p_organisation_id,auth.uid(),'commerce.pricing_manage') then
    raise exception 'Product reporting classification is not permitted' using errcode='42501';
  end if;
  if p_reporting_category not in ('pt_transformation','apparel','supplements','food_drink_consumables','classes','other_products_services','uncategorized')
     or nullif(btrim(p_reason),'') is null or length(p_reason)>240 then
    raise exception 'Product reporting classification is invalid' using errcode='22023';
  end if;
  select reporting_category into old_category from public.club_commerce_products
    where id=p_product_id and organisation_id=p_organisation_id for update;
  if not found then raise exception 'Product does not belong to this organisation' using errcode='42501'; end if;
  if p_order_id is not null and not exists(select 1 from public.club_orders where id=p_order_id and organisation_id=p_organisation_id) then
    raise exception 'Order does not belong to this organisation' using errcode='42501';
  end if;
  update public.club_commerce_products set reporting_category=p_reporting_category,updated_at=now()
    where id=p_product_id and organisation_id=p_organisation_id;
  if p_apply_to_existing_order_lines then
    update public.club_order_items set reporting_category=p_reporting_category
      where product_id=p_product_id and organisation_id=p_organisation_id
        and (p_order_id is null or order_id=p_order_id)
        and reporting_category is distinct from p_reporting_category;
    get diagnostics changed_lines=row_count;
  end if;
  select role into actor_role from public.club_members where organisation_id=p_organisation_id and user_id=auth.uid() and active limit 1;
  insert into public.club_audit_events(organisation_id,actor_user_id,actor_role,action,target_type,target_id,reason,metadata)
    values(p_organisation_id,auth.uid(),actor_role,'commerce.reporting_category_corrected','commerce_product',p_product_id,left(btrim(p_reason),240),
      jsonb_build_object('from',old_category,'to',p_reporting_category,'historical_lines_updated',changed_lines,'order_id',p_order_id));
  return jsonb_build_object('product_id',p_product_id,'reporting_category',p_reporting_category,'historical_lines_updated',changed_lines);
end;
$$;
revoke all on function public.club_set_product_reporting_category_secure(uuid,uuid,text,text,boolean,uuid) from public,anon;
grant execute on function public.club_set_product_reporting_category_secure(uuid,uuid,text,text,boolean,uuid) to authenticated;

-- New member-app orders link to a Club customer only when the same organisation
-- has exactly one customer row for the authenticated order user. Existing rows
-- are deliberately not backfilled by this trigger.
create or replace function public.club_associate_verified_member_order_customer()
returns trigger language plpgsql security definer set search_path=pg_catalog,public as $$
declare matches integer; matched_customer uuid;
begin
  if new.channel='member_app' and new.customer_id is null and new.user_id is not null then
    select count(*),(array_agg(c.id order by c.id))[1] into matches,matched_customer
    from public.club_customers c where c.organisation_id=new.organisation_id and c.user_id=new.user_id;
    if matches=1 then new.customer_id:=matched_customer; end if;
  end if;
  return new;
end;
$$;
alter function public.club_associate_verified_member_order_customer() owner to postgres;
revoke all on function public.club_associate_verified_member_order_customer() from public,anon,authenticated,service_role;
drop trigger if exists club_associate_verified_member_order_customer on public.club_orders;
create trigger club_associate_verified_member_order_customer
before insert on public.club_orders for each row
execute function public.club_associate_verified_member_order_customer();

create or replace function public.club_recover_stripe_commerce_checkout(
  p_actor_user_id uuid,p_attempt_id uuid,p_session_id text,p_payment_intent_id text,
  p_customer_id text,p_amount_minor integer,p_currency text,p_account_id text,p_provider_occurred_at timestamptz
) returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare a public.club_payment_attempts%rowtype; o public.club_orders%rowtype; actor_role text; outcome jsonb; was_duplicate boolean; duplicate_rows integer:=0;
begin
  if auth.role() is distinct from 'service_role' or p_actor_user_id is null
     or p_session_id !~ '^cs_(live|test)_[A-Za-z0-9]+$' or p_payment_intent_id !~ '^pi_[A-Za-z0-9]+$'
     or p_customer_id !~ '^cus_[A-Za-z0-9]+$' or p_amount_minor is null or p_amount_minor<=0
     or upper(p_currency) !~ '^[A-Z]{3}$' or p_account_id !~ '^acct_[A-Za-z0-9]+$'
     or p_provider_occurred_at is null then
    raise exception 'Stripe checkout recovery evidence is invalid' using errcode='22023';
  end if;
  select * into a from public.club_payment_attempts where id=p_attempt_id for update;
  if not found or a.stripe_merchant_entity is distinct from 'madhouse_products_services'
     or a.stripe_account_id is distinct from p_account_id or a.stripe_checkout_session_id is distinct from p_session_id
     or a.stripe_payment_intent_id is not null and a.stripe_payment_intent_id is distinct from p_payment_intent_id then
    raise exception 'Stripe session does not match the stored payment attempt' using errcode='23505';
  end if;
  select * into o from public.club_orders where id=a.order_id and organisation_id=a.organisation_id for update;
  if not found or a.user_id is distinct from o.user_id
     or (p_actor_user_id is distinct from a.user_id
       and not public.club_capability_allowed(a.organisation_id,p_actor_user_id,'finance.manage')) then
    raise exception 'Stripe checkout recovery actor is not authorised for the order' using errcode='42501';
  end if;
  if a.status='paid' and o.status in ('paid','fulfilled') then
    return jsonb_build_object('recovered',true,'already_paid',true,'order_id',o.id);
  end if;
  if a.status not in ('pending') or o.status<>'pending_payment' or p_amount_minor<>a.external_amount_minor
     or upper(p_currency)<>o.currency then
    raise exception 'Order is not eligible for Stripe payment recovery' using errcode='22023';
  end if;
  -- A pending order with prior sale, service, or supplier fulfilment evidence
  -- is anomalous. Stop for review instead of replaying any downstream effects.
  if exists(select 1 from public.club_stock_movements where organisation_id=o.organisation_id and order_id=o.id and movement_type='sale')
     or exists(select 1 from public.club_service_transactions st join public.club_order_items oi
       on oi.id=st.commerce_order_item_id and oi.organisation_id=st.organisation_id
       where oi.order_id=o.id and oi.organisation_id=o.organisation_id)
     or exists(select 1 from public.club_supplier_demand where organisation_id=o.organisation_id and order_id=o.id) then
    raise exception 'Existing stock or fulfilment evidence requires manual review before payment recovery' using errcode='23505';
  end if;
  outcome:=public.club_record_stripe_commerce_event(
    'r12_checkout_recovery:'||p_session_id,a.id,'madhouse_products_services',p_account_id,'checkout_paid',p_provider_occurred_at,
    p_session_id,p_payment_intent_id,p_customer_id,p_amount_minor,null,upper(p_currency),'paid');
  if coalesce((outcome->>'ignored')::boolean,false) or not exists(
    select 1 from public.club_payments where organisation_id=a.organisation_id
      and external_reference=p_payment_intent_id and amount_minor=p_amount_minor
      and currency=upper(p_currency) and status='paid'
  ) then raise exception 'Canonical Stripe capture did not confirm the native payment' using errcode='23505'; end if;
  update public.club_payments set created_at=p_provider_occurred_at
    where organisation_id=a.organisation_id and external_reference=p_payment_intent_id and status='paid';
  was_duplicate:=coalesce((outcome->>'duplicate')::boolean,false);
  update public.club_provider_financial_transactions
    set r12_duplicate=true,last_seen_at=now()
    where organisation_id=a.organisation_id and provider_type='stripe'
      and provider_account_key='madhouse_products_services' and event_kind='payment'
      and payment_intent_reference=p_payment_intent_id and not r12_duplicate;
  get diagnostics duplicate_rows=row_count;
  if not was_duplicate then
    select role into actor_role from public.club_members where organisation_id=a.organisation_id and user_id=p_actor_user_id and active limit 1;
    insert into public.club_audit_events(organisation_id,actor_user_id,actor_role,action,target_type,target_id,reason,metadata)
      values(a.organisation_id,p_actor_user_id,actor_role,'stripe.commerce_checkout_recovered','club_order',o.id,
        'Recovered after authoritative Stripe Checkout and PaymentIntent verification',
        jsonb_build_object('payment_attempt_id',a.id,'checkout_session_id',p_session_id,'payment_intent_id',p_payment_intent_id,'amount_minor',p_amount_minor,'currency',upper(p_currency),'provider_ledger_rows_marked_duplicate',duplicate_rows));
  end if;
  return jsonb_build_object('recovered',true,'already_paid',was_duplicate,'order_id',o.id,'payment_attempt_id',a.id);
end;
$$;
revoke all on function public.club_recover_stripe_commerce_checkout(uuid,uuid,text,text,text,integer,text,text,timestamptz) from public,anon,authenticated;
grant execute on function public.club_recover_stripe_commerce_checkout(uuid,uuid,text,text,text,integer,text,text,timestamptz) to service_role;

commit;
