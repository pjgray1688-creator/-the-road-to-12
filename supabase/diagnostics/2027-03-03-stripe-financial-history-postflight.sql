-- Run manually after the reviewed Stripe history migration. Read-only checks;
-- this script does not import provider data or change production state.
begin read only;

do $verify$
declare fn regprocedure; metadata record; missing_columns integer;
begin
  if to_regclass('public.club_provider_financial_transactions') is null
    or to_regclass('public.club_provider_customer_identity_links') is null then
    raise exception 'Shared provider ledger tables are missing';
  end if;
  select count(*) into missing_columns from unnest(array[
    'event_kind','payment_intent_reference','charge_reference','invoice_reference',
    'balance_transaction_reference','payout_reference','gross_minor','fee_minor','net_minor',
    'settlement_status','settlement_created_at','provider_metadata','r12_duplicate'
  ]) required(column_name)
  where not exists(select 1 from information_schema.columns c where c.table_schema='public'
    and c.table_name='club_provider_financial_transactions' and c.column_name=required.column_name);
  if missing_columns<>0 then raise exception 'Stripe financial ledger columns are incomplete'; end if;
  if not exists(select 1 from pg_constraint c where c.conrelid='public.club_provider_financial_transactions'::regclass
      and c.conname='club_provider_financial_transactions_provider_type_check' and c.convalidated
      and pg_get_constraintdef(c.oid) ilike '%gocardless%' and pg_get_constraintdef(c.oid) ilike '%stripe%')
    or not exists(select 1 from pg_constraint c where c.conrelid='public.club_provider_financial_transactions'::regclass
      and c.conname='club_provider_financial_transactions_provider_account_key_check' and c.convalidated
      and pg_get_constraintdef(c.oid) ilike '%carlton%' and pg_get_constraintdef(c.oid) ilike '%rotherham%'
      and pg_get_constraintdef(c.oid) ilike '%madhouse_franchise%' and pg_get_constraintdef(c.oid) ilike '%madhouse_products_services%') then
    raise exception 'Provider type or account constraints do not retain both GoCardless accounts and the two Stripe merchants';
  end if;
  if not exists(select 1 from pg_constraint c where c.conrelid='public.club_provider_customer_identity_links'::regclass
      and c.conname='club_provider_customer_identity_links_provider_type_check' and c.convalidated
      and pg_get_constraintdef(c.oid) ilike '%gocardless%' and pg_get_constraintdef(c.oid) ilike '%stripe%')
    or not exists(select 1 from pg_constraint c where c.conrelid='public.club_provider_customer_identity_links'::regclass
      and c.conname='club_provider_customer_identity_links_provider_account_key_check' and c.convalidated
      and pg_get_constraintdef(c.oid) ilike '%carlton%' and pg_get_constraintdef(c.oid) ilike '%rotherham%'
      and pg_get_constraintdef(c.oid) ilike '%madhouse_franchise%' and pg_get_constraintdef(c.oid) ilike '%madhouse_products_services%')
    or not exists(select 1 from pg_constraint c where c.conrelid='public.club_provider_customer_identity_links'::regclass
      and c.conname='club_provider_customer_identity_links_provider_customer_reference_check' and c.convalidated
      and pg_get_constraintdef(c.oid) ilike '%CU%' and pg_get_constraintdef(c.oid) ilike '%cus_%') then
    raise exception 'Provider identity constraints do not retain GoCardless references and isolate Stripe merchants';
  end if;
  if not exists(select 1 from pg_constraint c where c.conrelid='public.club_provider_financial_transactions'::regclass
      and c.contype='u' and pg_get_constraintdef(c.oid) ilike '%organisation_id, provider_type, provider_account_key, provider_transaction_reference%')
    or not exists(select 1 from pg_constraint c where c.conrelid='public.club_provider_financial_transactions'::regclass
      and c.contype='c' and c.conname='club_provider_financial_transactions_event_kind_check' and c.convalidated
      and pg_get_constraintdef(c.oid) ilike '%refund%' and pg_get_constraintdef(c.oid) ilike '%dispute%') then
    raise exception 'Provider financial event uniqueness or event-kind constraints are missing';
  end if;
  if not exists(select 1 from pg_constraint c where c.conrelid='public.club_provider_customer_identity_links'::regclass
      and c.contype='f' and c.confrelid='public.club_customers'::regclass
      and pg_get_constraintdef(c.oid) ilike '%customer_id, organisation_id%') then
    raise exception 'Provider identity link lacks its organisation-scoped customer foreign key';
  end if;
  if not exists(select 1 from pg_trigger t where t.tgrelid='public.club_provider_financial_transactions'::regclass
      and t.tgname='club_apply_provider_customer_identity_link' and not t.tgisinternal and t.tgenabled='O')
    or position('gocardless' in pg_get_functiondef('public.club_apply_provider_customer_identity_link()'::regprocedure))=0
    or position('stripe' in pg_get_functiondef('public.club_apply_provider_customer_identity_link()'::regprocedure))=0 then
    raise exception 'Provider identity trigger is missing or no longer supports both providers';
  end if;
  foreach fn in array array[
    to_regprocedure('public.club_import_stripe_financial_batch(uuid,uuid,text,jsonb,text)'),
    to_regprocedure('public.club_link_verified_stripe_customer(uuid,uuid,text,text,uuid,text,text)')
  ] loop
    select p.prosecdef,p.proconfig,pg_get_userbyid(p.proowner) owner_name into metadata
      from pg_proc p where p.oid=fn;
    if fn is null or not metadata.prosecdef or metadata.owner_name<>'postgres'
      or not ('search_path=pg_catalog, public'=any(metadata.proconfig))
      or not has_function_privilege('service_role',fn,'EXECUTE')
      or has_function_privilege('authenticated',fn,'EXECUTE') or has_function_privilege('anon',fn,'EXECUTE') then
      raise exception 'Stripe reconciliation RPC security or permissions are incorrect';
    end if;
  end loop;
  if (select count(*) from public.club_provider_financial_transactions where provider_type='gocardless')<>2002
    or (select count(*) from public.club_provider_financial_transactions where provider_type='gocardless' and customer_id is not null)<>1308 then
    raise exception 'GoCardless financial records or customer allocations differ from the verified baseline';
  end if;
  if exists(select 1 from public.club_provider_financial_transactions t
    where t.provider_type='stripe' and not t.r12_duplicate and t.event_kind='payment'
      and t.payment_intent_reference is not null and (
        exists(select 1 from public.club_payment_attempts a where a.stripe_merchant_entity=t.provider_account_key
          and a.stripe_payment_intent_id=t.payment_intent_reference and a.status='paid')
        or exists(select 1 from public.club_membership_join_requests j where j.stripe_merchant_entity=t.provider_account_key
          and j.stripe_payment_intent_id=t.payment_intent_reference and j.upfront_payment_state='confirmed' and not j.stripe_initial_charge_reversed)
        or exists(select 1 from public.club_stripe_commerce_events e where e.merchant_entity=t.provider_account_key
          and e.payment_intent_id=t.payment_intent_reference and e.event_type='checkout_paid'))) then
    raise exception 'Successful R12 Stripe payments are also included as non-duplicate provider gross';
  end if;
  if exists(select 1 from public.club_provider_financial_transactions t
    where t.provider_type='stripe' and not t.r12_duplicate and t.payment_intent_reference is not null
      and ((t.event_kind='refund' and exists(select 1 from public.club_stripe_commerce_events e
          where e.merchant_entity=t.provider_account_key and e.payment_intent_id=t.payment_intent_reference
            and e.event_type='charge_refunded' and coalesce(e.refunded_minor,0)>=t.amount_minor))
        or (t.event_kind='dispute' and exists(select 1 from public.club_stripe_commerce_events e
          where e.merchant_entity=t.provider_account_key and e.payment_intent_id=t.payment_intent_reference
            and e.event_type in ('dispute_opened','dispute_closed')))) then
    raise exception 'Stripe refund or dispute is already represented in R12 commerce';
  end if;
end;
$verify$;

select provider_type,provider_account_key,count(*) as rows
from public.club_provider_financial_transactions
where organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid
group by provider_type,provider_account_key
order by provider_type,provider_account_key;

select count(*) as gocardless_financial_rows,
  count(*) filter(where reconciliation_state='matched') as gocardless_matched_rows,
  count(*) filter(where reconciliation_state<>'matched') as gocardless_unallocated_rows
from public.club_provider_financial_transactions
where organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid and provider_type='gocardless';

select provider_account_key,event_kind,count(*) as events,
  sum(gross_minor)::bigint as gross_minor,
  sum(fee_minor)::bigint as observed_fee_minor,
  sum(net_minor)::bigint as observed_net_minor,
  count(*) filter(where balance_transaction_reference is not null) as with_balance_transaction,
  count(*) filter(where payout_reference is not null) as with_payout_reference,
  count(*) filter(where customer_id is null) as not_allocated_to_customer,
  count(*) filter(where r12_duplicate) as excluded_as_r12_duplicate
from public.club_provider_financial_transactions
where organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid and provider_type='stripe'
group by provider_account_key,event_kind
order by provider_account_key,event_kind;

select provider_account_key,provider_transaction_reference,count(*) as duplicate_count
from public.club_provider_financial_transactions
where organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid and provider_type='stripe'
group by provider_account_key,provider_transaction_reference having count(*)>1;

select provider_type,provider_account_key,count(*) as identity_links
from public.club_provider_customer_identity_links
where organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid
group by provider_type,provider_account_key order by provider_type,provider_account_key;

select p.proname,pg_get_userbyid(p.proowner) as owner,p.prosecdef as security_definer,p.proconfig,
  has_function_privilege('service_role',p.oid,'EXECUTE') as service_role_execute,
  has_function_privilege('authenticated',p.oid,'EXECUTE') as authenticated_execute,
  has_function_privilege('anon',p.oid,'EXECUTE') as anon_execute
from pg_proc p join pg_namespace n on n.oid=p.pronamespace
where n.nspname='public' and p.proname in ('club_import_stripe_financial_batch','club_link_verified_stripe_customer')
order by p.proname;

select count(*) as stripe_payment_intent_rows_also_in_r12_commerce
from public.club_provider_financial_transactions t
where t.organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid and t.provider_type='stripe' and t.event_kind='payment'
  and t.payment_intent_reference is not null and (
    exists(select 1 from public.club_payment_attempts a where a.stripe_merchant_entity=t.provider_account_key and a.stripe_payment_intent_id=t.payment_intent_reference and a.status='paid')
    or exists(select 1 from public.club_membership_join_requests j where j.stripe_merchant_entity=t.provider_account_key and j.stripe_payment_intent_id=t.payment_intent_reference and j.upfront_payment_state='confirmed' and not j.stripe_initial_charge_reversed)
    or exists(select 1 from public.club_stripe_commerce_events e where e.merchant_entity=t.provider_account_key and e.payment_intent_id=t.payment_intent_reference and e.event_type='checkout_paid')
  );

commit;
