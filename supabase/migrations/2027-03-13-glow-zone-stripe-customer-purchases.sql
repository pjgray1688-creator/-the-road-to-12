-- Customer initiated Glow Zone card purchases. Credits are created only from
-- a signed Products & Services Stripe event; no browser return grants minutes.
begin;

create table if not exists public.club_glow_stripe_purchases (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.club_organisations(id) on delete restrict,
  location_id uuid not null references public.club_locations(id) on delete restrict,
  customer_id uuid not null references public.club_customers(id) on delete restrict,
  user_id uuid not null references auth.users(id) on delete restrict,
  package_id text not null,
  package_items jsonb not null check(jsonb_typeof(package_items)='array'),
  minutes integer not null check(minutes between 1 and 3840),
  amount_minor integer not null check(amount_minor > 0),
  currency text not null check(currency='GBP'),
  state text not null default 'pending' check(state in ('pending','paid','failed','expired','refunded')),
  idempotency_key text not null,
  stripe_account_id text,
  stripe_customer_id text,
  stripe_checkout_session_id text,
  stripe_payment_intent_id text,
  refunded_minor integer not null default 0 check(refunded_minor between 0 and amount_minor),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(organisation_id,idempotency_key),
  unique(stripe_checkout_session_id),
  unique(stripe_payment_intent_id),
  foreign key(customer_id,organisation_id) references public.club_customers(id,organisation_id) on delete restrict,
  foreign key(location_id,organisation_id) references public.club_locations(id,organisation_id) on delete restrict
);
create table if not exists public.club_glow_stripe_events (
  stripe_event_id text primary key check(stripe_event_id ~ '^evt_[A-Za-z0-9]+$'),
  purchase_id uuid not null references public.club_glow_stripe_purchases(id) on delete restrict,
  event_type text not null,
  created_at timestamptz not null default now()
);
alter table public.club_glow_sales alter column actor_user_id drop not null;
alter table public.club_glow_sales add column if not exists stripe_payment_intent_id text;
alter table public.club_glow_sales add column if not exists stripe_account_id text;
alter table public.club_glow_sales add column if not exists refunded_minor integer not null default 0;
alter table public.club_glow_sales drop constraint if exists club_glow_sales_status_check;
alter table public.club_glow_sales add constraint club_glow_sales_status_check check(status in ('completed','refunded'));
alter table public.club_glow_sales add constraint club_glow_sales_refunded_minor_check check(refunded_minor between 0 and amount_minor);
create unique index if not exists club_glow_sales_payment_intent_uq on public.club_glow_sales(stripe_payment_intent_id) where stripe_payment_intent_id is not null;
alter table public.club_glow_stripe_purchases enable row level security;
alter table public.club_glow_stripe_events enable row level security;
revoke all on public.club_glow_stripe_purchases,public.club_glow_stripe_events from public,anon,authenticated;

create or replace function public.club_glow_prepare_stripe_purchase(
  p_organisation_id uuid,p_items jsonb,p_idempotency_key text
) returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_user uuid:=auth.uid(); c public.club_customers%rowtype; v_location uuid; v_member boolean; v_price integer:=0; v_minutes integer:=0;
  v_item jsonb; v_package text; v_quantity integer; v_unit_minutes integer; v_package_label text:=''; v_saved_items jsonb:='[]'::jsonb; p public.club_glow_stripe_purchases%rowtype;
begin
  if v_user is null or p_organisation_id is null
    or not exists(select 1 from public.club_organisations o where o.id=p_organisation_id and o.slug='madhouse-gym' and o.active)
    or length(btrim(coalesce(p_idempotency_key,''))) not between 8 and 160 or jsonb_typeof(p_items)<>'array'
    or jsonb_array_length(p_items) not between 1 and 12 then
    raise exception 'Glow Zone card purchase is unavailable' using errcode='42501';
  end if;
  if public.club_glow_effective_age_status(p_organisation_id,v_user)<>'verified' then
    raise exception 'Verified age 18 or over is required for Glow Zone purchases' using errcode='42501';
  end if;
  select * into c from public.club_customers where organisation_id=p_organisation_id and user_id=v_user and status='customer' for share;
  if not found or nullif(btrim(c.first_name),'') is null or nullif(btrim(c.last_name),'') is null or nullif(btrim(c.phone),'') is null then
    raise exception 'Complete Glow Zone customer details before purchase' using errcode='42501';
  end if;
  select id into v_location from public.club_locations where organisation_id=p_organisation_id and active and lower(name) like '%carlton%' order by id limit 1;
  if v_location is null or not exists(select 1 from public.club_location_service_hours where organisation_id=p_organisation_id and location_name='Carlton' and service_key='sunbeds') then
    raise exception 'Glow Zone Carlton is unavailable' using errcode='22023';
  end if;
  select exists(select 1 from public.club_membership_holders h join public.club_memberships m on m.id=h.membership_id and m.organisation_id=p_organisation_id
    where h.user_id=v_user and h.organisation_id=p_organisation_id and m.status='active' and m.starts_at<=now() and (m.ends_at is null or m.ends_at>now())) into v_member;
  for v_item in select value from jsonb_array_elements(p_items) loop
    v_package:=v_item->>'id'; v_quantity:=case when v_package='payg' then coalesce((v_item->>'minutes')::integer,0) else coalesce((v_item->>'quantity')::integer,0) end;
    if v_package='payg' and v_quantity between 1 and 240 then v_unit_minutes:=1; v_price:=v_price+v_quantity*100;
    elsif v_package in ('member-30','member-60','member-100') and v_member and v_quantity between 1 and 12 then
      v_unit_minutes:=case v_package when 'member-30' then 30 when 'member-60' then 60 else 100 end;
      v_price:=v_price+v_quantity*case v_package when 'member-30' then 1000 when 'member-60' then 1800 else 3000 end;
    elsif v_package in ('standard-30','standard-60','standard-100') and not v_member and v_quantity between 1 and 12 then
      v_unit_minutes:=case v_package when 'standard-30' then 30 when 'standard-60' then 60 else 100 end;
      v_price:=v_price+v_quantity*case v_package when 'standard-30' then 1500 when 'standard-60' then 2500 else 4000 end;
    else raise exception 'Glow Zone package does not match the verified customer price' using errcode='22023'; end if;
    v_minutes:=v_minutes+v_quantity*v_unit_minutes;
    v_package_label:=v_package_label||case when v_package_label='' then '' else '+' end||v_package||'x'||v_quantity::text;
    v_saved_items:=v_saved_items||jsonb_build_array(jsonb_build_object('id',v_package,'quantity',v_quantity,'minutes',v_quantity*v_unit_minutes));
  end loop;
  if v_minutes not between 1 and 3840 then raise exception 'Glow Zone basket exceeds its minute limit' using errcode='22023'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_organisation_id::text||':'||v_user::text||':'||v_saved_items::text,0));
  select * into p from public.club_glow_stripe_purchases where organisation_id=p_organisation_id and user_id=v_user
    and package_items=v_saved_items and state='pending' and created_at>now()-interval '12 hours' order by created_at desc limit 1 for update;
  if found then
    return jsonb_build_object('purchase_id',p.id,'customer_id',c.id,'location_id',p.location_id,'package_id',p.package_id,'package_items',p.package_items,
      'minutes',p.minutes,'amount_minor',p.amount_minor,'currency',p.currency,'state',p.state,'checkout_session_id',p.stripe_checkout_session_id,'stripe_customer_id',p.stripe_customer_id);
  end if;
  insert into public.club_glow_stripe_purchases(organisation_id,location_id,customer_id,user_id,package_id,package_items,minutes,amount_minor,currency,idempotency_key)
    values(p_organisation_id,v_location,c.id,v_user,v_package_label,v_saved_items,v_minutes,v_price,'GBP',btrim(p_idempotency_key))
    on conflict(organisation_id,idempotency_key) do nothing returning * into p;
  if p.id is null then
    select * into p from public.club_glow_stripe_purchases where organisation_id=p_organisation_id and idempotency_key=btrim(p_idempotency_key) for update;
    if p.customer_id<>c.id or p.package_items<>v_saved_items or p.minutes<>v_minutes or p.amount_minor<>v_price then
      raise exception 'Purchase request key was already used for different details' using errcode='23505';
    end if;
  end if;
  return jsonb_build_object('purchase_id',p.id,'customer_id',c.id,'location_id',v_location,'package_id',p.package_id,'package_items',p.package_items,'minutes',p.minutes,'amount_minor',p.amount_minor,'currency',p.currency,'state',p.state,'checkout_session_id',p.stripe_checkout_session_id,'stripe_customer_id',p.stripe_customer_id);
end; $$;

create or replace function public.club_glow_store_stripe_purchase_session(
  p_purchase_id uuid,p_account_id text,p_session_id text,p_checkout_url text,p_customer_id text
) returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare p public.club_glow_stripe_purchases%rowtype;
begin
  if auth.role() is distinct from 'service_role' or p_account_id !~ '^acct_[A-Za-z0-9]+$' or p_session_id !~ '^cs_' or p_checkout_url !~ '^https://checkout\.stripe\.com/' or p_customer_id !~ '^cus_[A-Za-z0-9]+$' then
    raise exception 'Stripe Checkout session is invalid' using errcode='42501';
  end if;
  select * into p from public.club_glow_stripe_purchases where id=p_purchase_id for update;
  if not found or p.state<>'pending' then raise exception 'Glow Zone purchase is no longer payable' using errcode='23505'; end if;
  if p.stripe_checkout_session_id is not null and p.stripe_checkout_session_id<>p_session_id then
    return jsonb_build_object('ignored',true,'checkout_session_id',p.stripe_checkout_session_id);
  end if;
  if p.stripe_customer_id is not null and p.stripe_customer_id<>p_customer_id then raise exception 'Stripe customer differs from the bound Glow Zone customer' using errcode='22023'; end if;
  update public.club_glow_stripe_purchases set stripe_account_id=p_account_id,stripe_checkout_session_id=p_session_id,
    stripe_customer_id=coalesce(stripe_customer_id,p_customer_id),updated_at=now() where id=p.id returning * into p;
  return jsonb_build_object('stored',true,'purchase_id',p.id,'checkout_session_id',p.stripe_checkout_session_id);
end; $$;

create or replace function public.club_glow_record_stripe_event(
  p_purchase_id uuid,p_event_id text,p_event_type text,p_account_id text,p_session_id text,p_payment_intent_id text,
  p_customer_id text,p_amount_minor integer,p_refunded_minor integer,p_currency text,p_status text,p_occurred_at timestamptz
) returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare p public.club_glow_stripe_purchases%rowtype; s public.club_glow_sales%rowtype; old_reversed integer; new_reversed integer; revoke_delta integer;
begin
  if auth.role() is distinct from 'service_role' or p_event_id !~ '^evt_[A-Za-z0-9]+$' or p_account_id !~ '^acct_[A-Za-z0-9]+$'
    or p_event_type not in ('checkout_paid','checkout_failed','checkout_expired','payment_intent_failed','charge_refunded') or p_occurred_at is null then
    raise exception 'Glow Zone Stripe event is invalid' using errcode='42501';
  end if;
  select * into p from public.club_glow_stripe_purchases where id=p_purchase_id for update;
  if not found or p.stripe_account_id is distinct from p_account_id or p.stripe_checkout_session_id is distinct from p_session_id or p.stripe_customer_id is distinct from p_customer_id then
    raise exception 'Stripe merchant or session does not match the Glow Zone purchase' using errcode='42501';
  end if;
  if exists(select 1 from public.club_glow_stripe_events where stripe_event_id=p_event_id) then return jsonb_build_object('duplicate',true,'state',p.state); end if;
  if p_event_type='checkout_paid' then
    if p_status is distinct from 'paid' or p_amount_minor is distinct from p.amount_minor or upper(coalesce(p_currency,''))<>p.currency or p_payment_intent_id is null
      or (p.stripe_payment_intent_id is not null and p.stripe_payment_intent_id<>p_payment_intent_id) then
      raise exception 'Stripe payment does not match the Glow Zone purchase total' using errcode='22023';
    end if;
    if p.state not in ('pending','paid') then raise exception 'Glow Zone purchase cannot transition to paid' using errcode='23505'; end if;
    if p.state='pending' then
      insert into public.club_glow_sales(organisation_id,location_id,user_id,package_id,minutes,amount_minor,tender_type,actor_user_id,idempotency_key,
        stripe_payment_intent_id,stripe_account_id)
      values(p.organisation_id,p.location_id,p.user_id,p.package_id,p.minutes,p.amount_minor,'external_card',null,'stripe:'||p.id::text,p_payment_intent_id,p_account_id)
      on conflict(organisation_id,idempotency_key) do nothing returning * into s;
      if s.id is null then select * into s from public.club_glow_sales where organisation_id=p.organisation_id and idempotency_key='stripe:'||p.id::text for update; end if;
      insert into public.club_service_credit_lots(organisation_id,user_id,customer_id,credit_key,unit,original_quantity,remaining_quantity,expires_at,
        source_type,source_reference,location_id,actor_user_id,idempotency_key)
      values(p.organisation_id,p.user_id,p.customer_id,'sunbed_minutes','minute',p.minutes,p.minutes,now()+interval '3 months','purchased',s.id::text,p.location_id,null,'stripe-sale:'||s.id::text)
      on conflict(organisation_id,idempotency_key) do nothing;
      update public.club_glow_stripe_purchases set state='paid',stripe_payment_intent_id=p_payment_intent_id,updated_at=p_occurred_at where id=p.id returning * into p;
    end if;
  elsif p_event_type in ('checkout_failed','checkout_expired') then
    if p.state='pending' then update public.club_glow_stripe_purchases set state=case when p_event_type='checkout_expired' then 'expired' else 'failed' end,updated_at=p_occurred_at where id=p.id returning * into p; end if;
  elsif p_event_type='payment_intent_failed' then
    if p.state<>'pending' or p_amount_minor is distinct from p.amount_minor or upper(coalesce(p_currency,''))<>p.currency then
      raise exception 'Failed Stripe PaymentIntent does not match the pending Glow Zone purchase' using errcode='22023';
    end if;
  else
    if p_payment_intent_id is distinct from p.stripe_payment_intent_id or p_refunded_minor is null or p_refunded_minor<p.refunded_minor or p_refunded_minor>p.amount_minor
      or p_amount_minor is distinct from p.amount_minor or upper(coalesce(p_currency,''))<>p.currency then
      raise exception 'Stripe refund does not match the Glow Zone payment' using errcode='22023';
    end if;
    select * into s from public.club_glow_sales where organisation_id=p.organisation_id and stripe_payment_intent_id=p_payment_intent_id for update;
    if not found then raise exception 'Glow Zone sale is missing for Stripe refund' using errcode='P0002'; end if;
    old_reversed:=floor(s.minutes::numeric*p.refunded_minor/p.amount_minor)::integer;
    new_reversed:=floor(s.minutes::numeric*p_refunded_minor/p.amount_minor)::integer;
    revoke_delta:=greatest(0,new_reversed-old_reversed);
    update public.club_glow_stripe_purchases set refunded_minor=p_refunded_minor,state=case when p_refunded_minor=p.amount_minor then 'refunded' else state end,updated_at=p_occurred_at where id=p.id returning * into p;
    update public.club_glow_sales set refunded_minor=p_refunded_minor,status=case when p_refunded_minor=amount_minor then 'refunded' else 'completed' end
      where organisation_id=p.organisation_id and stripe_payment_intent_id=p_payment_intent_id;
    update public.club_service_credit_lots set remaining_quantity=greatest(0,remaining_quantity-revoke_delta)
      where organisation_id=p.organisation_id and source_type='purchased' and source_reference=s.id::text and revoke_delta>0;
  end if;
  insert into public.club_glow_stripe_events(stripe_event_id,purchase_id,event_type,created_at) values(p_event_id,p.id,p_event_type,p_occurred_at);
  return jsonb_build_object('duplicate',false,'state',p.state);
end; $$;

alter function public.club_glow_prepare_stripe_purchase(uuid,jsonb,text) owner to postgres;
alter function public.club_glow_store_stripe_purchase_session(uuid,text,text,text,text) owner to postgres;
alter function public.club_glow_record_stripe_event(uuid,text,text,text,text,text,text,integer,integer,text,text,timestamptz) owner to postgres;
revoke all on function public.club_glow_prepare_stripe_purchase(uuid,jsonb,text),public.club_glow_store_stripe_purchase_session(uuid,text,text,text,text),
  public.club_glow_record_stripe_event(uuid,text,text,text,text,text,text,integer,integer,text,text,timestamptz) from public,anon,authenticated;
grant execute on function public.club_glow_prepare_stripe_purchase(uuid,jsonb,text) to authenticated;
grant execute on function public.club_glow_store_stripe_purchase_session(uuid,text,text,text,text),
  public.club_glow_record_stripe_event(uuid,text,text,text,text,text,text,integer,integer,text,text,timestamptz) to service_role;

create or replace function public.club_list_glow_finance_report(
  p_organisation_id uuid,p_from timestamptz,p_to timestamptz,p_location_id uuid default null
) returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public as $$
declare result jsonb;
begin
  if auth.uid() is null or not public.club_capability_allowed(p_organisation_id,auth.uid(),'finance.view') then raise exception 'Glow finance access is not permitted' using errcode='42501'; end if;
  if p_from is null or p_to is null or p_from>p_to or p_to-p_from>interval '367 days' then raise exception 'Glow finance date range is invalid' using errcode='22023'; end if;
  if p_location_id is not null and (not exists(select 1 from public.club_locations l where l.id=p_location_id and l.organisation_id=p_organisation_id and l.active)
    or not (public.club_location_authorized(p_organisation_id,p_location_id) or public.club_has_active_role(p_organisation_id,array['owner','gym_admin']))) then raise exception 'Glow finance location is outside authorised scope' using errcode='42501'; end if;
  select jsonb_build_object(
    'records',coalesce(jsonb_agg(jsonb_build_object('id',s.id,'amount_minor',s.amount_minor-s.refunded_minor,'gross_amount_minor',s.amount_minor,'refunded_minor',s.refunded_minor,'location_id',s.location_id,'status',s.status,'created_at',s.created_at,'tender_type',s.tender_type,'minutes',s.minutes-floor(s.minutes::numeric*s.refunded_minor/s.amount_minor)) order by s.created_at desc),'[]'::jsonb),
    'total_minor',coalesce(sum(s.amount_minor-s.refunded_minor),0),'completed_count',count(s.id),'minutes_sold',coalesce(sum(s.minutes-floor(s.minutes::numeric*s.refunded_minor/s.amount_minor)),0)
  ) into result from public.club_glow_sales s where s.organisation_id=p_organisation_id and s.status='completed'
    and s.created_at>=p_from and s.created_at<=p_to and (p_location_id is null or s.location_id=p_location_id)
    and (public.club_location_authorized(p_organisation_id,s.location_id) or public.club_has_active_role(p_organisation_id,array['owner','gym_admin']));
  return result;
end; $$;
alter function public.club_list_glow_finance_report(uuid,timestamptz,timestamptz,uuid) owner to postgres;
revoke all on function public.club_list_glow_finance_report(uuid,timestamptz,timestamptz,uuid) from public,anon,authenticated;
grant execute on function public.club_list_glow_finance_report(uuid,timestamptz,timestamptz,uuid) to authenticated;

commit;
