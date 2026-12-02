-- Verified external mandate mapping and provider transaction import.
-- This records existing GoCardless resources only; it never calls the provider.
begin;

do $preflight$
begin
  if to_regclass('public.club_membership_billing_arrangements') is null
     or to_regclass('public.club_membership_billing_obligations') is null
     or to_regclass('public.club_membership_billing_payments') is null
     or to_regclass('public.club_membership_billing_provider_events') is null
     or to_regclass('public.club_membership_holders') is null
     or to_regclass('public.club_member_import_rows') is null
     or to_regclass('public.club_gocardless_account_events') is null then
    raise exception 'GoCardless reconciliation prerequisites are missing';
  end if;
  if to_regprocedure('public.club_import_verified_gocardless_arrangement(uuid,uuid,uuid,uuid,text,text,text,text,integer,text,text,timestamptz,text)') is null
     or to_regprocedure('public.club_reconcile_gocardless_collection_event(text,text,text,timestamptz,text,boolean)') is null then
    raise exception 'Reviewed GoCardless RPC predecessors are missing';
  end if;
end;
$preflight$;

create table if not exists public.club_provider_financial_transactions (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.club_organisations(id) on delete cascade,
  provider_type text not null check (provider_type in ('gocardless')),
  provider_account_key text not null check (provider_account_key in ('carlton','rotherham')),
  provider_transaction_reference text not null,
  provider_customer_reference text,
  provider_mandate_reference text,
  provider_subscription_reference text,
  provider_status text not null,
  amount_minor integer not null check (amount_minor > 0),
  currency text not null check (currency ~ '^[A-Z]{3}$'),
  charge_date date,
  provider_created_at timestamptz,
  provider_status_updated_at timestamptz,
  arrangement_id uuid,
  membership_id uuid,
  customer_id uuid,
  reconciliation_state text not null default 'unmatched'
    check (reconciliation_state in ('matched','unmatched','ambiguous')),
  first_imported_by uuid references auth.users(id) on delete set null,
  imported_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  source_reason text not null,
  unique (organisation_id,provider_type,provider_account_key,provider_transaction_reference),
  foreign key (arrangement_id,organisation_id)
    references public.club_membership_billing_arrangements(id,organisation_id) on delete restrict,
  foreign key (membership_id,organisation_id)
    references public.club_memberships(id,organisation_id) on delete restrict,
  foreign key (customer_id,organisation_id)
    references public.club_customers(id,organisation_id) on delete restrict
);
do $mandate_preflight$
begin
  if exists(select 1 from public.club_membership_billing_arrangements
    where provider_type='gocardless' and provider_account_key is not null and provider_subscription_reference is not null
    group by organisation_id,provider_account_key,provider_subscription_reference having count(*)>1) then
    raise exception 'Duplicate account-scoped GoCardless mandate mappings require manual review before reconciliation';
  end if;
end;
$mandate_preflight$;
create unique index if not exists club_billing_gc_mandate_reference_uq
  on public.club_membership_billing_arrangements(organisation_id,provider_account_key,provider_subscription_reference)
  where provider_type='gocardless' and provider_account_key is not null and provider_subscription_reference is not null;
create index if not exists club_provider_financial_transactions_org_date_idx
  on public.club_provider_financial_transactions(organisation_id,provider_type,provider_created_at desc);
create index if not exists club_provider_financial_transactions_arrangement_idx
  on public.club_provider_financial_transactions(organisation_id,arrangement_id,provider_created_at desc)
  where arrangement_id is not null;
alter table public.club_provider_financial_transactions enable row level security;
revoke all on public.club_provider_financial_transactions from public,anon,authenticated,service_role;

-- Mandate-only contracts use the source member import's verified customer,
-- mandate, amount, cadence and next-date values. Native subscriptions are optional.
create or replace function public.club_import_verified_gocardless_arrangement(
  p_actor_user_id uuid,p_organisation_id uuid,p_customer_id uuid,p_membership_id uuid,
  p_account_key text,p_provider_customer_reference text,p_provider_mandate_reference text,
  p_provider_plan_reference text,p_amount_minor integer,p_currency text,p_frequency text,
  p_next_due_at timestamptz,p_reason text
) returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare actor_role text; c public.club_customers%rowtype; m public.club_memberships%rowtype;
  holder_count integer; source_customer_count integer; source_legacy_count integer; source_household_count integer; source_missing_customer_count integer;
  h public.club_membership_holders%rowtype; a public.club_membership_billing_arrangements%rowtype;
begin
  if auth.role()<>'service_role' or p_actor_user_id is null then
    raise exception 'GoCardless reconciliation requires the authenticated application service' using errcode='42501';
  end if;
  select role into actor_role from public.club_members
   where organisation_id=p_organisation_id and user_id=p_actor_user_id and active and role in ('owner','gym_admin');
  if actor_role is null or not exists(select 1 from public.club_organisations where id=p_organisation_id and active and lower(slug)='madhouse-gym') then
    raise exception 'GoCardless reconciliation management access is not permitted' using errcode='42501';
  end if;
  if p_account_key not in ('carlton','rotherham') or p_provider_customer_reference !~ '^CU[A-Za-z0-9_-]+$'
    or p_provider_mandate_reference !~ '^MD[A-Za-z0-9_-]+$'
    or (p_provider_plan_reference is not null and p_provider_plan_reference !~ '^SB[A-Za-z0-9_-]+$')
    or p_amount_minor is null or p_amount_minor<=0 or p_currency is distinct from 'GBP'
    or p_frequency not in ('weekly','monthly','quarterly','annual') or p_next_due_at is null
    or length(btrim(coalesce(p_reason,''))) not between 10 and 500 then
    raise exception 'Verified GoCardless schedule evidence is invalid' using errcode='22023';
  end if;
  select * into c from public.club_customers where id=p_customer_id and organisation_id=p_organisation_id for share;
  select * into m from public.club_memberships where id=p_membership_id and organisation_id=p_organisation_id for share;
  if c.id is null or m.id is null or m.status is distinct from 'active' then
    raise exception 'Selected imported customer or membership is not an active same-organisation record' using errcode='23514';
  end if;
  if p_provider_plan_reference is null then
    select count(distinct imported_customer_id),
      count(distinct nullif(btrim(normalized_values->>'legacyReference'),'')),
      count(*) filter(where nullif(btrim(normalized_values->>'householdReference'),'') is not null
        or nullif(btrim(normalized_values->>'responsiblePayerReference'),'') is not null),
      count(*) filter(where imported_customer_id is null)
      into source_customer_count,source_legacy_count,source_household_count,source_missing_customer_count
      from public.club_member_import_rows
      where organisation_id=p_organisation_id
        and normalized_values->>'providerCustomerReference'=p_provider_customer_reference
        and normalized_values->>'providerSubscriptionReference'=p_provider_mandate_reference;
    if source_customer_count<>1 or source_legacy_count<>1 or source_household_count>0 or source_missing_customer_count>0
      or not exists(select 1 from public.club_member_import_rows where organisation_id=p_organisation_id
        and imported_customer_id=p_customer_id
        and normalized_values->>'providerCustomerReference'=p_provider_customer_reference
        and normalized_values->>'providerSubscriptionReference'=p_provider_mandate_reference) then
      raise exception 'Mandate-only mapping lacks one exact, non-household Club Manager identity reference' using errcode='23514';
    end if;
  end if;
  select count(*) into holder_count from public.club_membership_holders
    where membership_id=m.id and organisation_id=p_organisation_id;
  if holder_count<>1 then
    raise exception 'Multi-holder and household memberships require individual payer review' using errcode='23514';
  end if;
  select * into h from public.club_membership_holders
   where membership_id=m.id and organisation_id=p_organisation_id for share;
  if not ((h.customer_id=p_customer_id) or (c.user_id is not null and h.user_id=c.user_id))
     or (c.user_id is not null and h.user_id is not null and c.user_id<>h.user_id) then
    raise exception 'The selected customer is not the exact verified membership holder' using errcode='23514';
  end if;
  if exists(select 1 from public.club_membership_billing_arrangements
    where organisation_id=p_organisation_id and membership_id=m.id) then
    select * into a from public.club_membership_billing_arrangements
      where organisation_id=p_organisation_id and membership_id=m.id for update;
    if a.provider_type='gocardless' and a.collection_control='external'
      and a.provider_account_key=p_account_key and a.customer_id=p_customer_id
      and a.provider_customer_reference=p_provider_customer_reference
      and a.provider_subscription_reference=p_provider_mandate_reference
      and a.provider_plan_reference is not distinct from p_provider_plan_reference then
      return jsonb_build_object('arrangement_id',a.id,'already_registered',true);
    end if;
    raise exception 'Membership already has a different billing arrangement' using errcode='23505';
  end if;
  if exists(select 1 from public.club_membership_billing_arrangements
    where organisation_id=p_organisation_id and provider_type='gocardless'
      and ((provider_account_key=p_account_key and provider_subscription_reference=p_provider_mandate_reference)
        or (provider_account_key is not null and provider_account_key<>p_account_key
          and (provider_customer_reference=p_provider_customer_reference or provider_subscription_reference=p_provider_mandate_reference)))) then
    raise exception 'GoCardless customer or mandate is already mapped or conflicts across accounts' using errcode='23505';
  end if;
  insert into public.club_membership_billing_arrangements(
    organisation_id,membership_id,user_id,customer_id,provider_type,payment_method_family,
    provider_customer_reference,provider_subscription_reference,provider_account_key,provider_plan_reference,
    amount_minor,currency,frequency,next_due_at,state,provider_authority_state,collection_status,
    collection_control,schedule_source,anniversary_established_at
  ) values (
    p_organisation_id,m.id,c.user_id,c.id,'gocardless','direct_debit',p_provider_customer_reference,
    p_provider_mandate_reference,p_account_key,p_provider_plan_reference,p_amount_minor,p_currency,p_frequency,
    p_next_due_at,'active','active','blocked','external','imported_contract',p_next_due_at
  ) returning * into a;
  insert into public.club_audit_events(organisation_id,actor_user_id,actor_role,action,target_type,target_id,reason,metadata)
  values(p_organisation_id,p_actor_user_id,actor_role,'gocardless.external_arrangement_registered',
    'membership_billing_arrangement',a.id,btrim(p_reason),jsonb_build_object(
      'account_key',p_account_key,'customer_reference',p_provider_customer_reference,
      'mandate_reference',p_provider_mandate_reference,'native_subscription_reference',p_provider_plan_reference,
      'schedule_source','imported_contract','collection_control','external','collection_status','blocked'));
  update public.club_provider_financial_transactions
     set arrangement_id=a.id,membership_id=a.membership_id,customer_id=a.customer_id,
         reconciliation_state='matched',last_seen_at=now()
   where organisation_id=p_organisation_id and provider_type='gocardless'
     and provider_account_key=p_account_key
     and provider_customer_reference=p_provider_customer_reference
     and provider_mandate_reference=p_provider_mandate_reference
     and (arrangement_id is null or arrangement_id=a.id);
  return jsonb_build_object('arrangement_id',a.id,'already_registered',false);
end;
$$;

create or replace function public.club_import_gocardless_financial_batch(
  p_actor_user_id uuid,p_organisation_id uuid,p_account_key text,p_transactions jsonb,p_reason text
) returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare actor_role text; item jsonb; ref text; customer_ref text; mandate_ref text; status_value text;
  amount_value integer; currency_value text; charge_value date; created_value timestamptz; updated_value timestamptz;
  old_status text; old_arrangement_id uuid;
  arrangement public.club_membership_billing_arrangements%rowtype; arrangement_count integer;
  existing public.club_provider_financial_transactions%rowtype; inserted boolean;
  imported_count integer:=0; updated_count integer:=0; linked_count integer:=0; unallocated_count integer:=0; unchanged_count integer:=0;
begin
  if auth.role()<>'service_role' or p_actor_user_id is null then
    raise exception 'GoCardless transaction import requires the authenticated application service' using errcode='42501';
  end if;
  select role into actor_role from public.club_members where organisation_id=p_organisation_id
    and user_id=p_actor_user_id and active and role in ('owner','gym_admin');
  if actor_role is null or p_organisation_id is distinct from 'fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid
    or p_account_key not in ('carlton','rotherham') or jsonb_typeof(p_transactions)<>'array'
    or jsonb_array_length(p_transactions)>100 or jsonb_array_length(p_transactions)=0
    or length(btrim(coalesce(p_reason,''))) not between 10 and 500 then
    raise exception 'GoCardless transaction import scope or batch is invalid' using errcode='22023';
  end if;
  for item in select value from jsonb_array_elements(p_transactions) loop
    ref:=item->>'provider_payment_reference'; customer_ref:=item->>'provider_customer_reference';
    mandate_ref:=item->>'provider_mandate_reference'; status_value:=item->>'provider_status';
    if ref !~ '^PM[A-Za-z0-9_-]+$' or customer_ref !~ '^CU[A-Za-z0-9_-]+$'
      or (mandate_ref is not null and mandate_ref !~ '^MD[A-Za-z0-9_-]+$')
      or status_value not in ('created','pending_customer_approval','pending_submission','submitted','confirmed','paid_out','failed','cancelled','charged_back','refunded','partially_refunded','late_failure_settled','customer_approval_denied','resubmission_requested','retry_scheduled')
      or (item->>'amount_minor') !~ '^[1-9][0-9]{0,8}$' or (item->>'amount_minor')::numeric>2147483647
      or upper(item->>'currency') !~ '^[A-Z]{3}$' then
      raise exception 'Provider transaction row failed validation' using errcode='22023';
    end if;
    amount_value:=(item->>'amount_minor')::integer; currency_value:=upper(item->>'currency');
    charge_value:=nullif(item->>'charge_date','')::date;
    created_value:=nullif(item->>'provider_created_at','')::timestamptz;
    updated_value:=nullif(item->>'provider_updated_at','')::timestamptz;
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext(p_organisation_id::text),pg_catalog.hashtext(p_account_key||':'||ref));
    select * into existing from public.club_provider_financial_transactions
      where organisation_id=p_organisation_id and provider_type='gocardless'
        and provider_account_key=p_account_key and provider_transaction_reference=ref for update;
    if found and (existing.amount_minor<>amount_value or existing.currency<>currency_value
      or existing.provider_customer_reference is distinct from customer_ref
      or existing.provider_mandate_reference is distinct from mandate_ref
      or (existing.provider_subscription_reference is not null and existing.provider_subscription_reference is distinct from nullif(item->>'provider_subscription_reference',''))) then
      raise exception 'Provider transaction reference conflicts with its previously imported evidence' using errcode='23505';
    end if;
    select count(*) into arrangement_count from public.club_membership_billing_arrangements a
      where a.organisation_id=p_organisation_id and a.provider_type='gocardless'
        and a.provider_account_key=p_account_key and a.provider_customer_reference=customer_ref
        and a.provider_subscription_reference=mandate_ref;
    if arrangement_count=1 then
      select * into arrangement from public.club_membership_billing_arrangements a
        where a.organisation_id=p_organisation_id and a.provider_type='gocardless'
          and a.provider_account_key=p_account_key and a.provider_customer_reference=customer_ref
          and a.provider_subscription_reference=mandate_ref;
    end if;
    if existing.id is not null and existing.arrangement_id is not null
      and arrangement_count=1 and existing.arrangement_id<>arrangement.id then
      raise exception 'Provider transaction is already linked to a different arrangement' using errcode='23505';
    end if;
    if existing.id is not null and existing.provider_status_updated_at is not null
      and (updated_value is null or updated_value<=existing.provider_status_updated_at) then
      unchanged_count:=unchanged_count+1;
      continue;
    end if;
    if existing.id is null then inserted:=true; old_status:=null; old_arrangement_id:=null;
    else inserted:=false; old_status:=existing.provider_status; old_arrangement_id:=existing.arrangement_id; end if;
    insert into public.club_provider_financial_transactions(
      organisation_id,provider_type,provider_account_key,provider_transaction_reference,
      provider_customer_reference,provider_mandate_reference,provider_subscription_reference,
      provider_status,amount_minor,currency,charge_date,provider_created_at,provider_status_updated_at,
      arrangement_id,membership_id,customer_id,reconciliation_state,first_imported_by,source_reason
    ) values(
      p_organisation_id,'gocardless',p_account_key,ref,customer_ref,mandate_ref,
      nullif(item->>'provider_subscription_reference',''),status_value,amount_value,currency_value,
      charge_value,created_value,updated_value,
      case when arrangement_count=1 then arrangement.id end,
      case when arrangement_count=1 then arrangement.membership_id end,
      case when arrangement_count=1 then arrangement.customer_id end,
      case when arrangement_count=1 then 'matched' when arrangement_count>1 then 'ambiguous' else 'unmatched' end,
      coalesce(existing.first_imported_by,p_actor_user_id),btrim(p_reason)
    ) on conflict(organisation_id,provider_type,provider_account_key,provider_transaction_reference)
    do update set provider_subscription_reference=coalesce(club_provider_financial_transactions.provider_subscription_reference,excluded.provider_subscription_reference),
      provider_status=excluded.provider_status,provider_status_updated_at=coalesce(excluded.provider_status_updated_at,club_provider_financial_transactions.provider_status_updated_at),
      charge_date=coalesce(excluded.charge_date,club_provider_financial_transactions.charge_date),
      provider_created_at=coalesce(club_provider_financial_transactions.provider_created_at,excluded.provider_created_at),
      arrangement_id=coalesce(club_provider_financial_transactions.arrangement_id,excluded.arrangement_id),
      membership_id=coalesce(club_provider_financial_transactions.membership_id,excluded.membership_id),
      customer_id=coalesce(club_provider_financial_transactions.customer_id,excluded.customer_id),
      reconciliation_state=case when club_provider_financial_transactions.arrangement_id is not null then 'matched' else excluded.reconciliation_state end,
      source_reason=excluded.source_reason,last_seen_at=now()
    returning * into existing;
    if inserted then imported_count:=imported_count+1;
    elsif old_status is distinct from existing.provider_status or (old_arrangement_id is null and existing.arrangement_id is not null) then updated_count:=updated_count+1;
    else unchanged_count:=unchanged_count+1; end if;
    if existing.reconciliation_state='matched' then linked_count:=linked_count+1; else unallocated_count:=unallocated_count+1; end if;
  end loop;
  insert into public.club_audit_events(organisation_id,actor_user_id,actor_role,action,target_type,target_id,reason,metadata)
  values(p_organisation_id,p_actor_user_id,actor_role,'gocardless.provider_financial_batch_imported',
    'provider_financial_batch',null,btrim(p_reason),jsonb_build_object('account_key',p_account_key,
      'batch_size',jsonb_array_length(p_transactions),'new_records',imported_count,'updated_records',updated_count,'linked_records',linked_count,
      'unallocated_records',unallocated_count,'unchanged_records',unchanged_count,'provider_write',false));
  return jsonb_build_object('imported',imported_count,'updated',updated_count,'linked',linked_count,
    'unallocated',unallocated_count,'unchanged',unchanged_count,'failed',0);
end;
$$;

create or replace function public.club_sync_gocardless_transaction_status()
returns trigger language plpgsql security definer set search_path=pg_catalog,public as $$
declare o public.club_membership_billing_obligations%rowtype; status_value text; account_key text;
begin
  if new.provider_type<>'gocardless' or new.obligation_id is null or new.provider_reference is null then return new; end if;
  status_value:=coalesce(new.payload->>'status',replace(new.event_type,'payment_',''));
  if status_value not in ('created','pending_customer_approval','pending_submission','submitted','confirmed','paid_out','failed','cancelled','charged_back','refunded','partially_refunded','late_failure_settled','customer_approval_denied','resubmission_requested','retry_scheduled') then return new; end if;
  select * into o from public.club_membership_billing_obligations where id=new.obligation_id and organisation_id=new.organisation_id;
  if not found or o.provider_type<>'gocardless' or o.provider_payment_reference is distinct from new.provider_reference then return new; end if;
  if o.last_provider_event_at is not null and new.provider_occurred_at is not null and new.provider_occurred_at<o.last_provider_event_at then return new; end if;
  select provider_account_key into account_key from public.club_membership_billing_arrangements
    where id=o.arrangement_id and organisation_id=o.organisation_id;
  if account_key is null then return new; end if;
  insert into public.club_provider_financial_transactions(
    organisation_id,provider_type,provider_account_key,provider_transaction_reference,
    provider_customer_reference,provider_mandate_reference,provider_status,amount_minor,currency,
    charge_date,provider_created_at,provider_status_updated_at,arrangement_id,membership_id,customer_id,
    reconciliation_state,source_reason
  ) values(new.organisation_id,'gocardless',coalesce(account_key,o.provider_account_key),new.provider_reference,
    o.provider_customer_reference,o.provider_subscription_reference,status_value,o.amount_minor,o.currency,
    o.provider_charge_date,o.provider_created_at,new.provider_occurred_at,o.arrangement_id,o.membership_id,o.customer_id,
    'matched','Imported from signed GoCardless lifecycle event')
  on conflict(organisation_id,provider_type,provider_account_key,provider_transaction_reference)
  do update set provider_status=excluded.provider_status,
    provider_status_updated_at=coalesce(excluded.provider_status_updated_at,club_provider_financial_transactions.provider_status_updated_at),
    reconciliation_state='matched',arrangement_id=excluded.arrangement_id,
    membership_id=excluded.membership_id,customer_id=excluded.customer_id,last_seen_at=now()
  where club_provider_financial_transactions.provider_status_updated_at is null
    or (excluded.provider_status_updated_at is not null
      and excluded.provider_status_updated_at>club_provider_financial_transactions.provider_status_updated_at);
  return new;
end;
$$;

-- Signed payment observations advance an already imported provider snapshot
-- even where Club Manager had no corresponding R12 billing obligation. This
-- never creates a transaction row from webhook metadata alone; periodic
-- account retrieval supplies the authoritative amount and currency.
create or replace function public.club_sync_gocardless_account_payment_observation()
returns trigger language plpgsql security definer set search_path=pg_catalog,public as $$
begin
  if new.resource_type<>'payments' or new.provider_status not in (
    'created','pending_customer_approval','pending_submission','submitted','confirmed','paid_out',
    'failed','cancelled','charged_back','refunded','partially_refunded','late_failure_settled',
    'customer_approval_denied','resubmission_requested','retry_scheduled'
  ) then return new; end if;
  update public.club_provider_financial_transactions t
     set provider_status=new.provider_status,
         provider_status_updated_at=new.occurred_at,
         last_seen_at=greatest(t.last_seen_at,new.received_at)
   where t.organisation_id=new.organisation_id and t.provider_type='gocardless'
     and t.provider_account_key=new.account_key and t.provider_transaction_reference=new.resource_id
     and t.provider_customer_reference is not distinct from new.customer_id
     and (t.provider_mandate_reference is null or new.mandate_id is null
       or t.provider_mandate_reference=new.mandate_id)
     and (t.provider_status_updated_at is null or new.occurred_at>t.provider_status_updated_at);
  return new;
end;
$$;
drop trigger if exists club_sync_gocardless_account_payment_observation on public.club_gocardless_account_events;
create trigger club_sync_gocardless_account_payment_observation after insert on public.club_gocardless_account_events
for each row execute function public.club_sync_gocardless_account_payment_observation();
drop trigger if exists club_sync_gocardless_transaction_status on public.club_membership_billing_provider_events;
create trigger club_sync_gocardless_transaction_status after insert on public.club_membership_billing_provider_events
for each row execute function public.club_sync_gocardless_transaction_status();
revoke all on function public.club_sync_gocardless_transaction_status() from public,anon,authenticated,service_role;
revoke all on function public.club_sync_gocardless_account_payment_observation() from public,anon,authenticated,service_role;

create or replace function public.club_list_gocardless_finance_transactions(
  p_organisation_id uuid,p_from timestamptz,p_to timestamptz,p_limit integer default 500
) returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public as $$
declare result jsonb;
begin
  if auth.uid() is null or not public.club_capability_allowed(p_organisation_id,auth.uid(),'finance.view')
    or p_from is null or p_to<=p_from or p_limit<1 or p_limit>3000 then
    raise exception 'GoCardless finance transaction access is not permitted' using errcode='42501';
  end if;
  select jsonb_build_object(
    'counts_by_status',coalesce((select jsonb_agg(jsonb_build_object('status',x.provider_status,'count',x.record_count,
      'amount_minor',x.amount_minor,'currency',x.currency) order by x.provider_status,x.currency)
      from (select provider_status,currency,count(*)::integer record_count,sum(amount_minor)::bigint amount_minor
        from public.club_provider_financial_transactions
        where organisation_id=p_organisation_id and provider_type='gocardless'
          and coalesce(provider_created_at,charge_date::timestamp at time zone 'UTC',imported_at)>=p_from
          and coalesce(provider_created_at,charge_date::timestamp at time zone 'UTC',imported_at)<p_to
        group by provider_status,currency) x),'[]'::jsonb),
    'provider_paid_out_minor',coalesce((select sum(amount_minor)::bigint from public.club_provider_financial_transactions
      where organisation_id=p_organisation_id and provider_type='gocardless' and provider_status='paid_out'
        and currency='GBP' and coalesce(provider_created_at,charge_date::timestamp at time zone 'UTC',imported_at)>=p_from
        and coalesce(provider_created_at,charge_date::timestamp at time zone 'UTC',imported_at)<p_to),0),
    'matched_count',(select count(*) from public.club_provider_financial_transactions where organisation_id=p_organisation_id and provider_type='gocardless' and reconciliation_state='matched' and coalesce(provider_created_at,charge_date::timestamp at time zone 'UTC',imported_at)>=p_from and coalesce(provider_created_at,charge_date::timestamp at time zone 'UTC',imported_at)<p_to),
    'unallocated_count',(select count(*) from public.club_provider_financial_transactions where organisation_id=p_organisation_id and provider_type='gocardless' and reconciliation_state<>'matched' and coalesce(provider_created_at,charge_date::timestamp at time zone 'UTC',imported_at)>=p_from and coalesce(provider_created_at,charge_date::timestamp at time zone 'UTC',imported_at)<p_to),
    'transactions',coalesce((select jsonb_agg(to_jsonb(t) order by coalesce(t.provider_created_at,t.imported_at) desc)
      from (select t.id,t.provider_account_key,t.provider_transaction_reference,t.provider_customer_reference,
        t.provider_mandate_reference,t.provider_status,t.amount_minor,t.currency,t.charge_date,t.provider_created_at,
        t.arrangement_id,t.membership_id,t.customer_id,t.reconciliation_state,t.imported_at,c.display_name as member_name
        from public.club_provider_financial_transactions t
        left join public.club_customers c on c.id=t.customer_id and c.organisation_id=t.organisation_id
        where t.organisation_id=p_organisation_id and t.provider_type='gocardless'
          and coalesce(t.provider_created_at,t.charge_date::timestamp at time zone 'UTC',t.imported_at)>=p_from
          and coalesce(t.provider_created_at,t.charge_date::timestamp at time zone 'UTC',t.imported_at)<p_to
        order by coalesce(t.provider_created_at,t.imported_at) desc limit p_limit) t),'[]'::jsonb)
  ) into result;
  return result;
end;
$$;

create or replace function public.club_list_customer_gocardless_transactions(p_organisation_id uuid,p_customer_id uuid)
returns jsonb language sql stable security definer set search_path=pg_catalog,public as $$
select coalesce(jsonb_agg(jsonb_build_object('id',t.id,'amount_minor',t.amount_minor,'currency',t.currency,
  'status',t.provider_status,'charge_date',t.charge_date,'created_at',t.provider_created_at,
  'account_key',t.provider_account_key,'reference',t.provider_transaction_reference,
  'reconciliation_state',t.reconciliation_state)
  order by coalesce(t.provider_created_at,t.imported_at) desc),'[]'::jsonb)
from public.club_provider_financial_transactions t
where t.organisation_id=p_organisation_id and t.provider_type='gocardless' and t.customer_id=p_customer_id
  and auth.uid() is not null
  and (public.club_capability_allowed(p_organisation_id,auth.uid(),'payments.take')
    or public.club_capability_allowed(p_organisation_id,auth.uid(),'payments.extend_grace'));
$$;

alter table public.club_provider_financial_transactions owner to postgres;
alter function public.club_import_verified_gocardless_arrangement(uuid,uuid,uuid,uuid,text,text,text,text,integer,text,text,timestamptz,text) owner to postgres;
alter function public.club_import_gocardless_financial_batch(uuid,uuid,text,jsonb,text) owner to postgres;
alter function public.club_list_gocardless_finance_transactions(uuid,timestamptz,timestamptz,integer) owner to postgres;
alter function public.club_list_customer_gocardless_transactions(uuid,uuid) owner to postgres;
alter function public.club_sync_gocardless_account_payment_observation() owner to postgres;
revoke all on function public.club_import_verified_gocardless_arrangement(uuid,uuid,uuid,uuid,text,text,text,text,integer,text,text,timestamptz,text) from public,anon,authenticated;
grant execute on function public.club_import_verified_gocardless_arrangement(uuid,uuid,uuid,uuid,text,text,text,text,integer,text,text,timestamptz,text) to service_role;
revoke all on function public.club_import_gocardless_financial_batch(uuid,uuid,text,jsonb,text) from public,anon,authenticated;
grant execute on function public.club_import_gocardless_financial_batch(uuid,uuid,text,jsonb,text) to service_role;
revoke all on function public.club_list_gocardless_finance_transactions(uuid,timestamptz,timestamptz,integer) from public,anon;
grant execute on function public.club_list_gocardless_finance_transactions(uuid,timestamptz,timestamptz,integer) to authenticated;
revoke all on function public.club_list_customer_gocardless_transactions(uuid,uuid) from public,anon;
grant execute on function public.club_list_customer_gocardless_transactions(uuid,uuid) to authenticated;

do $postflight$
declare fn regprocedure; meta record;
begin
  foreach fn in array array[
    to_regprocedure('public.club_import_verified_gocardless_arrangement(uuid,uuid,uuid,uuid,text,text,text,text,integer,text,text,timestamptz,text)'),
    to_regprocedure('public.club_import_gocardless_financial_batch(uuid,uuid,text,jsonb,text)'),
    to_regprocedure('public.club_list_gocardless_finance_transactions(uuid,timestamptz,timestamptz,integer)'),
    to_regprocedure('public.club_list_customer_gocardless_transactions(uuid,uuid)'),
    to_regprocedure('public.club_sync_gocardless_account_payment_observation()')
  ] loop
    select p.prosecdef,p.proconfig,pg_get_userbyid(p.proowner) owner_name into meta from pg_proc p where p.oid=fn;
    if fn is null or not meta.prosecdef or meta.owner_name<>'postgres' or not ('search_path=pg_catalog, public'=any(meta.proconfig)) then
      raise exception 'GoCardless reconciliation RPC security metadata failed for %',fn;
    end if;
  end loop;
  if has_table_privilege('anon','public.club_provider_financial_transactions','SELECT')
    or has_table_privilege('authenticated','public.club_provider_financial_transactions','SELECT') then
    raise exception 'Provider financial transaction table is directly exposed';
  end if;
  if not has_function_privilege('service_role','public.club_import_gocardless_financial_batch(uuid,uuid,text,jsonb,text)','EXECUTE')
    or not has_function_privilege('authenticated','public.club_list_gocardless_finance_transactions(uuid,timestamptz,timestamptz,integer)','EXECUTE')
    or not has_function_privilege('authenticated','public.club_list_customer_gocardless_transactions(uuid,uuid)','EXECUTE') then
    raise exception 'GoCardless reconciliation RPC grants are missing';
  end if;
end;
$postflight$;

commit;
