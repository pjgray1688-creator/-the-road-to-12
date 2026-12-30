begin;
set local lock_timeout='5s';

do $preflight$
begin
  if to_regclass('public.club_membership_counter_payments') is null
    or to_regclass('public.club_membership_billing_arrangements') is null
    or to_regclass('public.club_membership_billing_obligations') is null
    or to_regclass('public.club_membership_expected_payment_methods') is null
    or to_regclass('public.club_membership_shared_contracts') is null
    or to_regprocedure('public.club_next_membership_billing_due(timestamptz,text)') is null then
    raise exception 'Counter-sale recurring schedule prerequisites are missing';
  end if;
  if not exists(select 1 from information_schema.columns where table_schema='public' and table_name='club_membership_billing_arrangements' and column_name='billing_anchor_day')
    or not exists(select 1 from information_schema.columns where table_schema='public' and table_name='club_membership_billing_arrangements' and column_name='schedule_source')
    or not exists(select 1 from information_schema.columns where table_schema='public' and table_name='club_membership_billing_obligations' and column_name='coverage_start_at')
    or not exists(select 1 from information_schema.columns where table_schema='public' and table_name='club_membership_counter_payments' and column_name='verified_by')
    or not exists(select 1 from information_schema.columns where table_schema='public' and table_name='club_membership_counter_payments' and column_name='paid_through_date') then
    raise exception 'Counter-sale schedule columns differ from the reviewed schema';
  end if;
end;
$preflight$;

-- A confirmed in-person first payment creates a manual renewal schedule only.
-- It never creates a provider mandate, subscription, invoice or collection.
create or replace function public.club_materialize_madhouse_counter_membership_schedule()
returns trigger language plpgsql security definer set search_path=pg_catalog,public as $$
declare product public.club_products%rowtype; customer public.club_customers%rowtype;
  membership public.club_memberships%rowtype; shared public.club_membership_shared_contracts%rowtype;
  arrangement public.club_membership_billing_arrangements%rowtype; next_due timestamptz; following_due timestamptz;
  provider text; period text; actor_role text; recurring_amount integer; payer_customer_id uuid;
begin
  if new.organisation_id<>'fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid
    or new.state<>'confirmed' or new.membership_id is null
    or (tg_op='UPDATE' and (old.state='confirmed' or old.state is not distinct from new.state)) then return new; end if;
  select * into product from public.club_products where id=new.product_id and organisation_id=new.organisation_id;
  if not found or product.kind<>'membership' or product.billing<>'recurring' then return new; end if;
  select * into membership from public.club_memberships where id=new.membership_id and organisation_id=new.organisation_id for share;
  if not found or membership.status<>'active' or membership.product_id<>new.product_id then return new; end if;
  select * into customer from public.club_customers where id=new.customer_id and organisation_id=new.organisation_id;
  if not found then return new; end if;
  select * into shared from public.club_membership_shared_contracts
    where organisation_id=new.organisation_id and membership_id=new.membership_id for share;
  payer_customer_id:=coalesce(shared.responsible_payer_customer_id,new.customer_id);
  if payer_customer_id<>new.customer_id then
    insert into public.club_audit_events(organisation_id,actor_user_id,actor_role,action,target_type,target_id,reason,metadata)
      select new.organisation_id,new.verified_by,member.role,'membership.manual_schedule_needs_review','club_membership',new.membership_id,
        'Counter receipt payer differs from the shared contract responsible payer; no schedule was changed.',
        jsonb_build_object('counter_payment_id',new.id,'schedule_created',false)
      from public.club_members member where member.organisation_id=new.organisation_id and member.user_id=new.verified_by and member.active;
    return new;
  end if;
  select * into customer from public.club_customers where id=payer_customer_id and organisation_id=new.organisation_id;
  if not found then return new; end if;
  provider:=case new.method when 'cash' then 'cash' when 'bank_transfer' then 'bank_transfer' when 'external_card' then 'external_card' else null end;
  if provider is null then return new; end if;
  recurring_amount:=coalesce(shared.agreed_amount_minor,product.price_minor,new.amount_minor);
  if recurring_amount<=0 then return new; end if;
  next_due:=case when new.paid_through_date is not null
    then (new.paid_through_date+1)::timestamp at time zone 'Europe/London'
    else public.club_next_membership_billing_due(new.payment_received_at,'monthly') end;
  if next_due is null then return new; end if;
  following_due:=public.club_next_membership_billing_due(next_due,'monthly');
  period:=to_char(next_due at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"');

  -- The only payer is the existing payment customer. No household holder gets
  -- a separate arrangement or charge.
  insert into public.club_membership_billing_arrangements(
    organisation_id,membership_id,user_id,customer_id,provider_type,payment_method_family,
    amount_minor,currency,frequency,next_due_at,state,last_successful_payment_at,
    collection_control,collection_status,provider_authority_state,billing_anchor_day,
    schedule_source,anniversary_established_at
  ) values (
    new.organisation_id,new.membership_id,customer.user_id,payer_customer_id,provider,'other',
    recurring_amount,new.currency,'monthly',next_due,'active',new.payment_received_at,
    'r12','blocked','unknown',extract(day from next_due)::integer,
    'first_successful_payment',new.payment_received_at
  ) on conflict (organisation_id,membership_id) do nothing;
  select * into arrangement from public.club_membership_billing_arrangements
    where organisation_id=new.organisation_id and membership_id=new.membership_id;
  if not found or arrangement.customer_id is distinct from payer_customer_id or arrangement.amount_minor<>recurring_amount
    or arrangement.currency<>new.currency or arrangement.frequency<>'monthly'
    or arrangement.collection_control<>'r12' or arrangement.provider_type is null
    or arrangement.provider_type not in ('cash','bank_transfer','external_card') then
    insert into public.club_audit_events(organisation_id,actor_user_id,actor_role,action,target_type,target_id,reason,metadata)
      select new.organisation_id,new.verified_by,member.role,'membership.manual_schedule_needs_review','club_membership',new.membership_id,
        'Confirmed first counter payment did not replace an existing payer or billing arrangement.',
        jsonb_build_object('counter_payment_id',new.id,'amount_minor',new.amount_minor,'method',new.method,'arrangement_preserved',true)
      from public.club_members member where member.organisation_id=new.organisation_id and member.user_id=new.verified_by and member.active;
    return new;
  end if;

  insert into public.club_membership_billing_obligations(
    organisation_id,arrangement_id,membership_id,user_id,customer_id,provider_type,payment_method_family,
    amount_minor,currency,frequency,next_due_at,period_key,state,coverage_start_at,coverage_end_at
  ) values (
    new.organisation_id,arrangement.id,new.membership_id,customer.user_id,payer_customer_id,provider,'other',
    recurring_amount,new.currency,'monthly',next_due,period,'upcoming',next_due,following_due
  ) on conflict (arrangement_id,period_key) do nothing;

  if new.method in ('cash','external_card') and not exists(
    select 1 from public.club_membership_billing_arrangements a where a.organisation_id=new.organisation_id
      and a.membership_id=new.membership_id and a.provider_type in ('stripe','gocardless')
      and (a.state='active' or coalesce(a.provider_authority_state,'unknown') not in ('cancelled','expired','failed','replaced'))
  ) then
    insert into public.club_membership_expected_payment_methods(organisation_id,membership_id,customer_id,expected_method,reason,confirmed_by)
      values(new.organisation_id,new.membership_id,payer_customer_id,
        case when new.method='cash' then 'cash' else 'in_gym_card' end,
        'Expected method recorded from a staff-verified first membership payment; no future collection was initiated.',new.verified_by)
      on conflict (organisation_id,membership_id,customer_id) do nothing;
  end if;
  select role into actor_role from public.club_members where organisation_id=new.organisation_id and user_id=new.verified_by and active;
  insert into public.club_audit_events(organisation_id,actor_user_id,actor_role,action,target_type,target_id,metadata)
    values(new.organisation_id,new.verified_by,actor_role,'membership.manual_recurring_schedule_created','club_membership',new.membership_id,
      jsonb_build_object('counter_payment_id',new.id,'amount_minor',new.amount_minor,'currency',new.currency,'method',new.method,
        'payment_received_at',new.payment_received_at,'next_due_at',next_due,'collection_created',false,'provider_authority_created',false,
        'single_payer_customer_id',payer_customer_id));
  return new;
end; $$;

drop trigger if exists club_madhouse_counter_membership_schedule on public.club_membership_counter_payments;
create trigger club_madhouse_counter_membership_schedule
after insert or update on public.club_membership_counter_payments
for each row execute function public.club_materialize_madhouse_counter_membership_schedule();
revoke all on function public.club_materialize_madhouse_counter_membership_schedule() from public,anon,authenticated;

-- Recover only already staff-verified recurring counter receipts with no
-- arrangement. A real verified receipt, not catalogue price or expiry, anchors
-- the next date. Existing provider/manual arrangements are left untouched.
do $backfill$
declare payment public.club_membership_counter_payments%rowtype; product public.club_products%rowtype;
  customer public.club_customers%rowtype; arrangement public.club_membership_billing_arrangements%rowtype;
  membership public.club_memberships%rowtype; shared public.club_membership_shared_contracts%rowtype;
  next_due timestamptz; following_due timestamptz; period text; recurring_amount integer;
begin
  for payment in
    select distinct on (counter.membership_id) counter.*
    from public.club_membership_counter_payments counter
    -- Production applied this backfill with `cm` because `membership` is also
    -- the PL/pgSQL row variable declared by this DO block (42702 otherwise).
    join public.club_memberships cm on cm.id=counter.membership_id and cm.organisation_id=counter.organisation_id
      and cm.product_id=counter.product_id
    join public.club_products current_product on current_product.id=counter.product_id and current_product.organisation_id=counter.organisation_id
    where counter.organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid
      and counter.state='confirmed' and counter.reconciliation_state='verified' and counter.verified_by is not null
      and counter.verified_at is not null and counter.membership_id is not null and current_product.kind='membership'
      and current_product.billing='recurring' and cm.status='active'
      and not exists(select 1 from public.club_membership_billing_arrangements existing
        where existing.organisation_id=counter.organisation_id and existing.membership_id=counter.membership_id)
    order by counter.membership_id,counter.payment_received_at desc,counter.id desc
  loop
    select * into product from public.club_products where id=payment.product_id and organisation_id=payment.organisation_id;
    select * into membership from public.club_memberships where id=payment.membership_id and organisation_id=payment.organisation_id;
    select * into customer from public.club_customers where id=payment.customer_id and organisation_id=payment.organisation_id;
    if membership.id is null or membership.status<>'active' or customer.id is null then continue; end if;
    select * into shared from public.club_membership_shared_contracts
      where organisation_id=payment.organisation_id and membership_id=payment.membership_id;
    if shared.responsible_payer_customer_id is not null and shared.responsible_payer_customer_id<>payment.customer_id then continue; end if;
    recurring_amount:=coalesce(shared.agreed_amount_minor,product.price_minor,payment.amount_minor);
    if recurring_amount<=0 then continue; end if;
    next_due:=case when payment.paid_through_date is not null
      then (payment.paid_through_date+1)::timestamp at time zone 'Europe/London'
      else public.club_next_membership_billing_due(payment.payment_received_at,'monthly') end;
    if next_due is null then continue; end if;
    following_due:=public.club_next_membership_billing_due(next_due,'monthly');
    period:=to_char(next_due at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"');
    insert into public.club_membership_billing_arrangements(
      organisation_id,membership_id,user_id,customer_id,provider_type,payment_method_family,
      amount_minor,currency,frequency,next_due_at,state,last_successful_payment_at,collection_control,
      collection_status,provider_authority_state,billing_anchor_day,schedule_source,anniversary_established_at
    ) values(payment.organisation_id,payment.membership_id,customer.user_id,customer.id,
      case payment.method when 'cash' then 'cash' when 'bank_transfer' then 'bank_transfer' else 'external_card' end,'other',
      recurring_amount,payment.currency,'monthly',next_due,'active',payment.payment_received_at,'r12','blocked','unknown',
      extract(day from next_due)::integer,'first_successful_payment',payment.payment_received_at)
    on conflict(organisation_id,membership_id) do nothing returning * into arrangement;
    if arrangement.id is null then
      select * into arrangement from public.club_membership_billing_arrangements
        where organisation_id=payment.organisation_id and membership_id=payment.membership_id;
    end if;
    if arrangement.id is null or arrangement.customer_id is distinct from customer.id or arrangement.amount_minor<>recurring_amount
      or arrangement.currency<>payment.currency or arrangement.frequency<>'monthly'
      or arrangement.collection_control<>'r12' or arrangement.provider_type is null
      or arrangement.provider_type not in ('cash','bank_transfer','external_card') then continue; end if;
    insert into public.club_membership_billing_obligations(
      organisation_id,arrangement_id,membership_id,user_id,customer_id,provider_type,payment_method_family,
      amount_minor,currency,frequency,next_due_at,period_key,state,coverage_start_at,coverage_end_at
    ) values(payment.organisation_id,arrangement.id,payment.membership_id,customer.user_id,customer.id,arrangement.provider_type,'other',
      arrangement.amount_minor,arrangement.currency,'monthly',next_due,period,'upcoming',next_due,following_due)
    on conflict(arrangement_id,period_key) do nothing;
    if payment.method in ('cash','external_card') then
      insert into public.club_membership_expected_payment_methods(organisation_id,membership_id,customer_id,expected_method,reason,confirmed_by)
      values(payment.organisation_id,payment.membership_id,customer.id,case when payment.method='cash' then 'cash' else 'in_gym_card' end,
        'Expected method recorded from an existing staff-verified first membership payment; no future collection was initiated.',payment.verified_by)
      on conflict(organisation_id,membership_id,customer_id) do nothing;
    end if;
    insert into public.club_audit_events(organisation_id,actor_role,action,target_type,target_id,metadata)
      values(payment.organisation_id,'system','membership.verified_counter_schedule_backfilled','club_membership',payment.membership_id,
        jsonb_build_object('counter_payment_id',payment.id,'verified_payment_received_at',payment.payment_received_at,
          'next_due_at',next_due,'amount_minor',payment.amount_minor,'method',payment.method,'collection_created',false,
          'existing_arrangements_preserved',true));
  end loop;
end;
$backfill$;

do $postflight$
begin
  if not exists(select 1 from pg_trigger where tgrelid='public.club_membership_counter_payments'::regclass
    and tgname='club_madhouse_counter_membership_schedule' and not tgisinternal)
    or has_function_privilege('authenticated','public.club_materialize_madhouse_counter_membership_schedule()','execute') then
    raise exception 'Manual recurring schedule trigger was not installed safely';
  end if;
end;
$postflight$;

commit;
