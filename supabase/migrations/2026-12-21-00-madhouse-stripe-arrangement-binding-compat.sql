-- Derive account/merchant identity for existing Madhouse Stripe arrangements
-- only from an exact subscription and payer match in canonical R12 records.
-- This does not create, change, or cancel a provider collection.
begin;

do $preflight$
begin
  if to_regclass('public.club_membership_billing_arrangements') is null
     or to_regclass('public.club_membership_join_requests') is null
     or to_regclass('public.club_existing_member_payment_flows') is null then
    raise exception 'Stripe arrangement binding prerequisites are not installed';
  end if;
  if exists (
    select 1 from (values
      ('club_membership_billing_arrangements','organisation_id'),
      ('club_membership_billing_arrangements','membership_id'),
      ('club_membership_billing_arrangements','customer_id'),
      ('club_membership_billing_arrangements','provider_type'),
      ('club_membership_billing_arrangements','provider_subscription_reference'),
      ('club_membership_join_requests','organisation_id'),
      ('club_membership_join_requests','membership_id'),
      ('club_membership_join_requests','customer_id'),
      ('club_membership_join_requests','stripe_subscription_id'),
      ('club_membership_join_requests','stripe_account_id'),
      ('club_membership_join_requests','stripe_merchant_entity'),
      ('club_existing_member_payment_flows','organisation_id'),
      ('club_existing_member_payment_flows','membership_id'),
      ('club_existing_member_payment_flows','customer_id'),
      ('club_existing_member_payment_flows','stripe_subscription_id'),
      ('club_existing_member_payment_flows','stripe_account_id'),
      ('club_existing_member_payment_flows','stripe_merchant_entity')
    ) required(table_name,column_name)
    where not exists (
      select 1 from information_schema.columns c
      where c.table_schema='public' and c.table_name=required.table_name and c.column_name=required.column_name
    )
  ) then raise exception 'Canonical Stripe subscription binding columns are incomplete'; end if;
end;
$preflight$;

alter table public.club_membership_billing_arrangements
  add column if not exists stripe_account_id text,
  add column if not exists stripe_merchant_entity text;

do $binding_preflight$
begin
  -- A subscription can bind only when both canonical records agree on the
  -- exact Madhouse tenant, membership, payer, provider subscription and account.
  if exists (
    with source_bindings as (
      select r.organisation_id,r.membership_id,r.customer_id,r.stripe_subscription_id as subscription_id,
        r.stripe_account_id,r.stripe_merchant_entity
      from public.club_membership_join_requests r
      where r.membership_id is not null and r.stripe_subscription_id is not null
      union all
      select f.organisation_id,f.membership_id,f.customer_id,f.stripe_subscription_id,
        f.stripe_account_id,f.stripe_merchant_entity
      from public.club_existing_member_payment_flows f
      where f.stripe_subscription_id is not null
    )
    select 1
    from public.club_membership_billing_arrangements a
    join public.club_organisations org on org.id=a.organisation_id and lower(org.slug)='madhouse-gym'
    join source_bindings b on b.organisation_id=a.organisation_id and b.membership_id=a.membership_id
      and b.customer_id=a.customer_id and b.subscription_id=a.provider_subscription_reference
    where a.provider_type='stripe'
      and (b.stripe_merchant_entity is distinct from 'madhouse_franchise'
        or b.stripe_account_id !~ '^acct_[A-Za-z0-9]+$')
  ) then
    raise exception 'A matched Madhouse Stripe subscription has missing or non-Franchise account evidence; review the provider records before continuing';
  end if;

  if exists (
    with source_bindings as (
      select r.organisation_id,r.membership_id,r.customer_id,r.stripe_subscription_id as subscription_id,
        r.stripe_account_id,r.stripe_merchant_entity
      from public.club_membership_join_requests r
      where r.membership_id is not null and r.stripe_subscription_id is not null
      union all
      select f.organisation_id,f.membership_id,f.customer_id,f.stripe_subscription_id,
        f.stripe_account_id,f.stripe_merchant_entity
      from public.club_existing_member_payment_flows f
      where f.stripe_subscription_id is not null
    )
    select 1
    from public.club_membership_billing_arrangements a
    join public.club_organisations org on org.id=a.organisation_id and lower(org.slug)='madhouse-gym'
    join source_bindings b on b.organisation_id=a.organisation_id and b.membership_id=a.membership_id
      and b.customer_id=a.customer_id and b.subscription_id=a.provider_subscription_reference
    where a.provider_type='stripe' and (
      (a.stripe_account_id is not null and a.stripe_account_id is distinct from b.stripe_account_id)
      or (a.stripe_merchant_entity is not null and a.stripe_merchant_entity is distinct from b.stripe_merchant_entity)
    )
  ) then
    raise exception 'An existing Madhouse Stripe arrangement binding conflicts with its exact provider subscription evidence';
  end if;

  if exists (
    with source_bindings as (
      select r.organisation_id,r.membership_id,r.customer_id,r.stripe_subscription_id as subscription_id,
        r.stripe_account_id,r.stripe_merchant_entity
      from public.club_membership_join_requests r
      where r.membership_id is not null and r.stripe_subscription_id is not null
      union all
      select f.organisation_id,f.membership_id,f.customer_id,f.stripe_subscription_id,
        f.stripe_account_id,f.stripe_merchant_entity
      from public.club_existing_member_payment_flows f
      where f.stripe_subscription_id is not null
    )
    select a.organisation_id,a.membership_id,a.customer_id,a.provider_subscription_reference
    from public.club_membership_billing_arrangements a
    join public.club_organisations org on org.id=a.organisation_id and lower(org.slug)='madhouse-gym'
    join source_bindings b on b.organisation_id=a.organisation_id and b.membership_id=a.membership_id
      and b.customer_id=a.customer_id and b.subscription_id=a.provider_subscription_reference
    where a.provider_type='stripe'
    group by a.organisation_id,a.membership_id,a.customer_id,a.provider_subscription_reference
    having count(distinct (b.stripe_merchant_entity,b.stripe_account_id))>1
  ) then
    raise exception 'Conflicting canonical Stripe account evidence exists for a Madhouse subscription; no arrangement binding was written';
  end if;
end;
$binding_preflight$;

do $constraint$
begin
  if not exists(select 1 from pg_constraint where conrelid='public.club_membership_billing_arrangements'::regclass
      and conname='club_membership_billing_arrangements_stripe_binding_ck') then
    alter table public.club_membership_billing_arrangements
      add constraint club_membership_billing_arrangements_stripe_binding_ck check (
        (stripe_account_id is null and stripe_merchant_entity is null)
        or (stripe_account_id is not null and stripe_account_id ~ '^acct_[A-Za-z0-9]+$'
          and stripe_merchant_entity is not null and stripe_merchant_entity='madhouse_franchise')
      );
  end if;
end;
$constraint$;

with source_bindings as (
  select r.organisation_id,r.membership_id,r.customer_id,r.stripe_subscription_id as subscription_id,
    r.stripe_account_id,r.stripe_merchant_entity
  from public.club_membership_join_requests r
  where r.membership_id is not null and r.stripe_subscription_id is not null
  union all
  select f.organisation_id,f.membership_id,f.customer_id,f.stripe_subscription_id,
    f.stripe_account_id,f.stripe_merchant_entity
  from public.club_existing_member_payment_flows f
  where f.stripe_subscription_id is not null
), unique_binding as (
  select organisation_id,membership_id,customer_id,subscription_id,
    min(stripe_account_id) as stripe_account_id,min(stripe_merchant_entity) as stripe_merchant_entity
  from source_bindings
  group by organisation_id,membership_id,customer_id,subscription_id
  having count(distinct (stripe_merchant_entity,stripe_account_id))=1
)
update public.club_membership_billing_arrangements a
set stripe_account_id=b.stripe_account_id,stripe_merchant_entity=b.stripe_merchant_entity
from unique_binding b
join public.club_organisations org on org.id=b.organisation_id and lower(org.slug)='madhouse-gym'
where a.organisation_id=b.organisation_id and a.membership_id=b.membership_id and a.customer_id=b.customer_id
  and a.provider_type='stripe' and a.provider_subscription_reference=b.subscription_id
  and a.stripe_account_id is null and a.stripe_merchant_entity is null;

do $postflight$
begin
  if exists (
    with source_bindings as (
      select r.organisation_id,r.membership_id,r.customer_id,r.stripe_subscription_id as subscription_id,
        r.stripe_account_id,r.stripe_merchant_entity
      from public.club_membership_join_requests r
      where r.membership_id is not null and r.stripe_subscription_id is not null
      union all
      select f.organisation_id,f.membership_id,f.customer_id,f.stripe_subscription_id,
        f.stripe_account_id,f.stripe_merchant_entity
      from public.club_existing_member_payment_flows f
      where f.stripe_subscription_id is not null
    )
    select 1
    from public.club_membership_billing_arrangements a
    join public.club_organisations org on org.id=a.organisation_id and lower(org.slug)='madhouse-gym'
    join source_bindings b on b.organisation_id=a.organisation_id and b.membership_id=a.membership_id
      and b.customer_id=a.customer_id and b.subscription_id=a.provider_subscription_reference
    where a.provider_type='stripe' and (
      a.stripe_account_id is distinct from b.stripe_account_id
      or a.stripe_merchant_entity is distinct from b.stripe_merchant_entity
    )
  ) then raise exception 'Exact Madhouse Stripe arrangement binding did not persist'; end if;

  if exists(select 1 from public.club_membership_billing_arrangements a
      join public.club_organisations org on org.id=a.organisation_id and lower(org.slug)='madhouse-gym'
      where a.provider_type='stripe' and ((a.stripe_account_id is null)<>(a.stripe_merchant_entity is null)
        or (a.stripe_account_id is not null and (a.stripe_account_id !~ '^acct_[A-Za-z0-9]+$' or a.stripe_merchant_entity<>'madhouse_franchise')))) then
    raise exception 'Madhouse Stripe arrangement binding constraint postflight failed';
  end if;
end;
$postflight$;

commit;
