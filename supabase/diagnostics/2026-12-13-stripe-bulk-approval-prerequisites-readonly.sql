-- Production prerequisite check for audited Stripe customer identity approval.
-- Read-only: this reports concrete required objects and grants; it makes no changes.
with required_tables(table_name) as (values
  ('club_provider_customer_identity_links'),
  ('club_provider_financial_transactions'),
  ('club_customers'),
  ('club_members'),
  ('club_organisations'),
  ('club_audit_events')
), table_checks as (
  select r.table_name, to_regclass('public.'||r.table_name) as relation_oid
  from required_tables r
), rpc as (
  select to_regprocedure('public.club_link_verified_stripe_customer(uuid,uuid,text,text,uuid,text,text)')::oid as function_oid
)
select 'table'::text as object_type,
       t.table_name as object_name,
       t.relation_oid is not null as present,
       case when t.relation_oid is null then 'MISSING'
            when c.relrowsecurity then 'PRESENT_RLS_ENABLED'
            else 'PRESENT_RLS_DISABLED' end as verification,
       null::boolean as anon_execute,
       null::boolean as authenticated_execute,
       null::boolean as service_role_execute,
       null::text as definition
from table_checks t
left join pg_class c on c.oid=t.relation_oid
union all
select 'function',
       'public.club_link_verified_stripe_customer(uuid,uuid,text,text,uuid,text,text)',
       r.function_oid is not null,
       case when r.function_oid is null then 'MISSING'
            else 'PRESENT_CHECK_DEFINITION_FOR_TENANT_MERCHANT_AUDIT_AND_IDEMPOTENCY' end,
       case when r.function_oid is null then null else has_function_privilege('anon',r.function_oid,'EXECUTE') end,
       case when r.function_oid is null then null else has_function_privilege('authenticated',r.function_oid,'EXECUTE') end,
       case when r.function_oid is null then null else has_function_privilege('service_role',r.function_oid,'EXECUTE') end,
       case when r.function_oid is null then null else pg_get_functiondef(r.function_oid) end
from rpc r
order by object_type,object_name;
