-- Read-only verification after applying
-- 2027-03-05-provider-customer-identity-duplicates.sql.
select
  conname,
  pg_get_constraintdef(oid) as constraint_definition
from pg_constraint
where conrelid='public.club_provider_customer_identity_links'::regclass
  and contype in ('u','f','c')
order by contype,conname;

do $assertions$
begin
  if exists(select 1 from pg_constraint where conrelid='public.club_provider_customer_identity_links'::regclass
    and contype='u' and pg_get_constraintdef(oid)='UNIQUE (organisation_id, provider_type, provider_account_key, customer_id)') then
    raise exception 'Old one-provider-per-local-customer constraint remains';
  end if;
  if not exists(select 1 from pg_constraint where conrelid='public.club_provider_customer_identity_links'::regclass
    and contype='u' and pg_get_constraintdef(oid)='UNIQUE (organisation_id, provider_type, provider_account_key, provider_customer_reference)') then
    raise exception 'Provider identity uniqueness is missing';
  end if;
  if not has_function_privilege('service_role','public.club_link_verified_gocardless_customer(uuid,uuid,text,text,uuid,text,text)','EXECUTE')
    or not has_function_privilege('service_role','public.club_link_verified_stripe_customer(uuid,uuid,text,text,uuid,text,text)','EXECUTE')
    or has_function_privilege('authenticated','public.club_link_verified_gocardless_customer(uuid,uuid,text,text,uuid,text,text)','EXECUTE')
    or has_function_privilege('anon','public.club_link_verified_stripe_customer(uuid,uuid,text,text,uuid,text,text)','EXECUTE') then
    raise exception 'Provider identity RPC execution grants are not service-role-only';
  end if;
end;
$assertions$;

select
  organisation_id,
  provider_type,
  provider_account_key,
  customer_id,
  count(*) as linked_provider_customers
from public.club_provider_customer_identity_links
group by organisation_id,provider_type,provider_account_key,customer_id
having count(*)>1
order by linked_provider_customers desc,organisation_id,provider_type,provider_account_key,customer_id;

select
  l.organisation_id,
  l.provider_type,
  l.provider_account_key,
  l.provider_customer_reference,
  l.customer_id,
  count(t.id) as transaction_count,
  count(*) filter(where t.id is not null and t.customer_id=l.customer_id and t.reconciliation_state='matched') as allocated_transaction_count,
  count(*) filter(where t.id is not null and (t.customer_id is distinct from l.customer_id or t.reconciliation_state<>'matched')) as allocation_exception_count
from public.club_provider_customer_identity_links l
left join public.club_provider_financial_transactions t
  on t.organisation_id=l.organisation_id
 and t.provider_type=l.provider_type
 and t.provider_account_key=l.provider_account_key
 and t.provider_customer_reference=l.provider_customer_reference
group by l.organisation_id,l.provider_type,l.provider_account_key,l.provider_customer_reference,l.customer_id
order by l.provider_type,l.provider_account_key,l.provider_customer_reference;
