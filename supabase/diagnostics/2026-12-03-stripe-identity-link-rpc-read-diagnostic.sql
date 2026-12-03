-- Read-only evidence bundle for the Stripe customer identity approval failure.
-- Run as a database operator after Production evidence is authorized. This
-- script performs no writes and does not read customer names, emails or tokens.
begin read only;

select current_database() as database_name, current_user as diagnostic_role,
  to_regprocedure('public.club_link_verified_stripe_customer(uuid,uuid,text,text,uuid,text,text)') as expected_rpc;

-- Exact function signature, ownership, security mode, path, grants and body.
select p.oid::regprocedure as signature, pg_get_userbyid(p.proowner) as owner,
  p.prosecdef as security_definer, p.proconfig as function_settings,
  has_function_privilege('service_role',p.oid,'EXECUTE') as service_role_execute,
  has_function_privilege('authenticated',p.oid,'EXECUTE') as authenticated_execute,
  has_function_privilege('anon',p.oid,'EXECUTE') as anon_execute,
  pg_get_functiondef(p.oid) as function_definition
from pg_proc p join pg_namespace n on n.oid=p.pronamespace
where n.nspname='public' and p.proname in ('club_link_verified_stripe_customer','club_apply_provider_customer_identity_link');

-- Relations referenced by the function through PostgreSQL dependency tracking.
select distinct dependent.oid::regprocedure as function_signature,
  referenced_ns.nspname as schema_name, referenced.relname as relation_name,
  has_table_privilege(pg_get_userbyid(dependent.proowner),referenced.oid,'select') as definer_select,
  has_table_privilege(pg_get_userbyid(dependent.proowner),referenced.oid,'insert') as definer_insert,
  has_table_privilege(pg_get_userbyid(dependent.proowner),referenced.oid,'update') as definer_update
from pg_proc dependent join pg_namespace fn_ns on fn_ns.oid=dependent.pronamespace
join pg_depend d on d.classid='pg_proc'::regclass and d.objid=dependent.oid
join pg_class referenced on d.refclassid='pg_class'::regclass and d.refobjid=referenced.oid
join pg_namespace referenced_ns on referenced_ns.oid=referenced.relnamespace
where fn_ns.nspname='public' and dependent.proname in ('club_link_verified_stripe_customer','club_apply_provider_customer_identity_link')
  and referenced_ns.nspname='public' order by function_signature,relation_name;

-- Dependencies whose definitions/grants are not represented by pg_depend.
select to_regprocedure('public.club_capability_allowed(uuid,uuid,text)') as capability_evaluator,
  case when to_regprocedure('public.club_capability_allowed(uuid,uuid,text)') is not null
    then has_function_privilege('postgres','public.club_capability_allowed(uuid,uuid,text)','EXECUTE') end as definer_can_check_capability,
  to_regclass('public.club_members') as members_relation,
  to_regclass('public.club_organisations') as organisation_relation,
  to_regclass('public.club_customers') as customer_relation,
  to_regclass('public.club_provider_customer_identity_links') as identity_relation,
  to_regclass('public.club_provider_financial_transactions') as financial_relation,
  to_regclass('public.club_membership_billing_arrangements') as arrangements_relation,
  to_regclass('public.club_audit_events') as audit_relation;
select to_regprocedure('public.club_append_audit_event(uuid,text,text,uuid,uuid,text,jsonb)') as generic_audit_rpc,
  case when to_regprocedure('public.club_append_audit_event(uuid,text,text,uuid,uuid,text,jsonb)') is not null then
    has_function_privilege('postgres','public.club_append_audit_event(uuid,text,text,uuid,uuid,text,jsonb)','EXECUTE') end as postgres_can_execute_audit_rpc,
  'The Stripe link RPC writes club_audit_events directly; it does not call club_append_audit_event.' as audit_path_note;

select relation_name,
  has_table_privilege('service_role',relation_name,'select') as service_role_select,
  has_table_privilege('service_role',relation_name,'insert') as service_role_insert,
  has_table_privilege('service_role',relation_name,'update') as service_role_update,
  has_table_privilege('postgres',relation_name,'select') as definer_select,
  has_table_privilege('postgres',relation_name,'insert') as definer_insert,
  has_table_privilege('postgres',relation_name,'update') as definer_update
from (values ('public.club_members'::regclass),('public.club_organisations'::regclass),('public.club_customers'::regclass),
  ('public.club_provider_customer_identity_links'::regclass),('public.club_provider_financial_transactions'::regclass),
  ('public.club_membership_billing_arrangements'::regclass),('public.club_audit_events'::regclass)) dependencies(relation_name)
order by relation_name;

-- Relevant constraints and foreign keys, including identity uniqueness and audit dependencies.
select c.conrelid::regclass as relation_name,c.conname,c.contype,c.convalidated,pg_get_constraintdef(c.oid) as definition
from pg_constraint c
where c.conrelid in ('public.club_provider_customer_identity_links'::regclass,
  'public.club_provider_financial_transactions'::regclass,'public.club_audit_events'::regclass)
order by relation_name,c.contype,c.conname;

-- Column, trigger and index contract used by the link RPC.
select table_name,column_name,data_type,is_nullable,column_default
from information_schema.columns
where table_schema='public' and table_name in ('club_provider_customer_identity_links','club_provider_financial_transactions','club_audit_events')
  and (table_name<>'club_audit_events' or column_name in ('organisation_id','actor_user_id','actor_role','action','target_type','target_id','reason','metadata'))
order by table_name,ordinal_position;
select t.tgname,t.tgenabled,pg_get_triggerdef(t.oid) as trigger_definition
from pg_trigger t where t.tgrelid='public.club_provider_financial_transactions'::regclass and not t.tgisinternal;
select indexrelid::regclass as index_name,pg_get_indexdef(indexrelid) as index_definition
from pg_index where indrelid='public.club_provider_customer_identity_links'::regclass;

-- Effective operator scope and authoritative account keys.
select m.organisation_id,o.slug,o.active as organisation_active,m.role,m.active as membership_active
from public.club_members m join public.club_organisations o on o.id=m.organisation_id
where m.organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid
  and m.role in ('owner','gym_admin') and m.active order by m.role;
select provider_type,provider_account_key,count(*) as row_count
from public.club_provider_financial_transactions
where organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid and provider_type='stripe'
group by provider_type,provider_account_key order by provider_account_key;

-- Counts of pre-existing allocation conflicts and links. No customer PII is selected.
select provider_account_key,count(*) as conflicting_allocated_transactions
from public.club_provider_financial_transactions
where organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid and provider_type='stripe'
  and provider_customer_reference is not null and customer_id is not null
group by provider_account_key,provider_customer_reference having count(distinct customer_id)>1
order by provider_account_key;
select l.provider_account_key,count(*) as linked_identities,
  count(*) filter(where exists(select 1 from public.club_provider_financial_transactions t
    where t.organisation_id=l.organisation_id and t.provider_type=l.provider_type
      and t.provider_account_key=l.provider_account_key and t.provider_customer_reference=l.provider_customer_reference
      and t.customer_id is not null and t.customer_id<>l.customer_id)) as link_transaction_conflicts
from public.club_provider_customer_identity_links l
where l.organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid and l.provider_type='stripe'
group by l.provider_account_key order by l.provider_account_key;

-- Audit relation RLS, grants and triggers relevant to a SECURITY DEFINER insert.
select c.relrowsecurity,c.relforcerowsecurity,pg_get_userbyid(c.relowner) as table_owner,
  has_table_privilege('postgres','public.club_audit_events','insert') as definer_insert,
  has_table_privilege('service_role','public.club_audit_events','insert') as service_role_insert
from pg_class c where c.oid='public.club_audit_events'::regclass;
select polname,polcmd,polroles,pg_get_expr(polqual,polrelid) as using_expression,
  pg_get_expr(polwithcheck,polrelid) as check_expression
from pg_policy where polrelid='public.club_audit_events'::regclass;

commit;
