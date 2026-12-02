-- Run manually after the reviewed Stripe history migration. Read-only checks;
-- this script does not import provider data or change production state.
begin read only;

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
    exists(select 1 from public.club_payment_attempts a where a.stripe_merchant_entity=t.provider_account_key and a.stripe_payment_intent_id=t.payment_intent_reference)
    or exists(select 1 from public.club_membership_join_requests j where j.stripe_merchant_entity=t.provider_account_key and j.stripe_payment_intent_id=t.payment_intent_reference)
    or exists(select 1 from public.club_stripe_commerce_events e where e.merchant_entity=t.provider_account_key and e.payment_intent_id=t.payment_intent_reference)
  );

commit;
