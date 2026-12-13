-- Allow the Products & Services endpoint to durably classify externally
-- managed Stripe Connect PaymentIntents delivered to the same merchant
-- account. No payment, order, membership, stock, or collection state changes.

do $classification_constraints$
declare constraint_row record;
begin
  for constraint_row in
    select c.conname
    from pg_constraint c
    where c.conrelid='public.club_stripe_webhook_classifications'::regclass
      and c.contype='c'
      and pg_get_constraintdef(c.oid) like '%stripe_event_type%'
  loop
    execute format('alter table public.club_stripe_webhook_classifications drop constraint %I',constraint_row.conname);
  end loop;

  for constraint_row in
    select c.conname
    from pg_constraint c
    where c.conrelid='public.club_stripe_webhook_classifications'::regclass
      and c.contype='c'
      and pg_get_constraintdef(c.oid) like '%processing_context%'
      and pg_get_constraintdef(c.oid) like '%external_connect_payment%'
  loop
    execute format('alter table public.club_stripe_webhook_classifications drop constraint %I',constraint_row.conname);
  end loop;
end;
$classification_constraints$;

alter table public.club_stripe_webhook_classifications
  add constraint club_stripe_webhook_classifications_event_scope_ck check (
    (classification='external_connect_payment'
      and merchant_entity in ('madhouse_franchise','madhouse_products_services')
      and stripe_event_type in ('payment_intent.payment_failed','payment_intent.succeeded','payment_intent.processing')
      and stripe_object_id is not null
      and stripe_object_id ~ '^pi_[A-Za-z0-9]+$'
      and connect_application_id is not null
      and connect_application_id ~ '^ca_[A-Za-z0-9]+$'
      and application_fee_minor is not null
      and application_fee_minor>0)
    or (classification='non_class_event' and merchant_entity='madhouse_products_services')
    or (classification in ('commerce_attempt_mismatch','commerce_attempt_missing')
      and merchant_entity='madhouse_products_services'
      and stripe_event_type='checkout.session.expired'
      and stripe_object_id is not null
      and stripe_object_id ~ '^cs_(test|live)_[A-Za-z0-9]+$')
  ),
  add constraint club_stripe_webhook_classifications_context_ck check (
    (classification='external_connect_payment'
      and ((merchant_entity='madhouse_franchise' and processing_context='franchise_connect')
        or (merchant_entity='madhouse_products_services' and processing_context='commerce')))
    or (classification='non_class_event' and processing_context='classes')
    or (classification in ('commerce_attempt_mismatch','commerce_attempt_missing') and processing_context='commerce')
  );

create or replace function public.club_record_stripe_webhook_classification(
  p_event_id text,
  p_merchant_entity text,
  p_processing_context text,
  p_classification text,
  p_account_id text,
  p_event_type text,
  p_object_id text,
  p_attempt_id uuid default null,
  p_event_time timestamptz default null,
  p_connect_application_id text default null,
  p_application_fee_minor integer default null
) returns jsonb language plpgsql security definer set search_path=pg_catalog,public,auth as $$
declare
  a public.club_payment_attempts%rowtype;
  prior public.club_stripe_webhook_classifications%rowtype;
  stored_classification text:=p_classification;
  org_id uuid;
  inserted_classification text;
begin
  if auth.role() is distinct from 'service_role' then
    raise exception 'Trusted Stripe webhook classification required' using errcode='42501';
  end if;
  if p_event_id is null or p_event_id !~ '^evt_[A-Za-z0-9]+$'
    or p_account_id is null or p_account_id !~ '^acct_[A-Za-z0-9]+$'
    or p_event_time is null or p_merchant_entity is null or p_merchant_entity not in ('madhouse_franchise','madhouse_products_services')
    or p_processing_context is null or p_processing_context not in ('franchise_connect','classes','commerce') then
    raise exception 'Stripe webhook classification is invalid' using errcode='22023';
  end if;

  select * into prior from public.club_stripe_webhook_classifications
    where merchant_entity=p_merchant_entity and processing_context=p_processing_context
      and provider_event_key=p_event_id;
  if found then
    return jsonb_build_object('recorded',true,'duplicate',true,'classification',prior.classification,'processing_context',prior.processing_context);
  end if;

  if p_classification='external_connect_payment' then
    if not ((p_merchant_entity='madhouse_franchise' and p_processing_context='franchise_connect')
        or (p_merchant_entity='madhouse_products_services' and p_processing_context='commerce'))
      or p_event_type is null
      or p_event_type not in ('payment_intent.payment_failed','payment_intent.succeeded','payment_intent.processing')
      or p_object_id is null
      or p_object_id !~ '^pi_[A-Za-z0-9]+$'
      or p_connect_application_id is null
      or p_connect_application_id !~ '^ca_[A-Za-z0-9]+$'
      or p_application_fee_minor is null or p_application_fee_minor<=0 then
      raise exception 'External Connect payment classification is invalid' using errcode='22023';
    end if;
  elsif p_classification='non_class_event' then
    if p_merchant_entity<>'madhouse_products_services' or p_processing_context<>'classes'
      or p_event_type is null
      or p_event_type not in ('checkout.session.completed','checkout.session.async_payment_succeeded','checkout.session.async_payment_failed','checkout.session.expired','payment_intent.payment_failed')
      or p_object_id is null then
      raise exception 'Non-class Products and Services event classification is invalid' using errcode='22023';
    end if;
    if p_attempt_id is not null then
      select * into a from public.club_payment_attempts where id=p_attempt_id;
      if found then org_id:=a.organisation_id; end if;
    end if;
  elsif p_classification='commerce_attempt_mismatch' then
    if p_merchant_entity<>'madhouse_products_services' or p_processing_context<>'commerce'
      or p_event_type is null
      or p_event_type<>'checkout.session.expired'
      or p_object_id is null or p_object_id !~ '^cs_(test|live)_[A-Za-z0-9]+$' or p_attempt_id is null then
      raise exception 'Commerce mismatch classification is invalid' using errcode='22023';
    end if;
    select * into a from public.club_payment_attempts where id=p_attempt_id;
    if not found then
      stored_classification:='commerce_attempt_missing';
    else
      if a.stripe_checkout_session_id is distinct from p_object_id then
        raise exception 'Stripe Checkout session does not match the referenced attempt' using errcode='22023';
      end if;
      if a.stripe_merchant_entity='madhouse_products_services' and a.stripe_account_id=p_account_id then
        raise exception 'Commerce attempt merchant mismatch is no longer present' using errcode='22023';
      end if;
      org_id:=a.organisation_id;
    end if;
  else
    raise exception 'Unsupported Stripe webhook classification' using errcode='22023';
  end if;

  insert into public.club_stripe_webhook_classifications(
    provider_event_key,merchant_entity,processing_context,classification,stripe_account_id,stripe_event_type,stripe_object_id,
    payment_attempt_id,organisation_id,attempt_merchant_entity,attempt_stripe_account_id,
    connect_application_id,application_fee_minor,event_occurred_at
  ) values (
    p_event_id,p_merchant_entity,p_processing_context,stored_classification,p_account_id,p_event_type,p_object_id,
    p_attempt_id,org_id,a.stripe_merchant_entity,a.stripe_account_id,
    p_connect_application_id,p_application_fee_minor,p_event_time
  ) on conflict(merchant_entity,processing_context,provider_event_key) do nothing
  returning classification into inserted_classification;

  if not found then
    select * into prior from public.club_stripe_webhook_classifications
      where merchant_entity=p_merchant_entity and processing_context=p_processing_context
        and provider_event_key=p_event_id;
    if not found then raise exception 'Stripe classification conflict could not be read' using errcode='40001'; end if;
    return jsonb_build_object('recorded',true,'duplicate',true,'classification',prior.classification,'processing_context',prior.processing_context);
  end if;

  return jsonb_build_object('recorded',true,'duplicate',false,'classification',inserted_classification,'processing_context',p_processing_context);
end;
$$;

revoke all on function public.club_record_stripe_webhook_classification(text,text,text,text,text,text,text,uuid,timestamptz,text,integer) from public,anon,authenticated;
grant execute on function public.club_record_stripe_webhook_classification(text,text,text,text,text,text,text,uuid,timestamptz,text,integer) to service_role;
