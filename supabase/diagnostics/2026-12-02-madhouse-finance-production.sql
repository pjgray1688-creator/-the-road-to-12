-- READ ONLY: run against the Madhouse production database before applying any
-- Finance repair. This reports live catalog definitions, grants, required
-- columns and ledger checksums without reading customer or transaction rows.

select migration_name, checksum, applied_at
from public.r12_schema_migrations
where migration_name in (
  'supabase/migrations/2026-11-13-club-finance-revenue-breakdowns.sql',
  'supabase/migrations/2026-11-13-club-glow-finance-report-rpc.sql',
  'supabase/migrations/2026-11-13-club-finance-member-counts-rpc.sql',
  'supabase/migrations/2026-12-11-club-pos-line-refunds.sql',
  'supabase/migrations/2027-01-28-club-staff-data-access-expand.sql',
  'supabase/migrations/2027-01-29-club-staff-data-access-contract.sql',
  'supabase/migrations/2027-02-28-gocardless-financial-reconciliation-workflow.sql'
)
order by migration_name;

with required(name, signature) as (values
  ('club_list_finance_reconciliation','public.club_list_finance_reconciliation(uuid,timestamptz,timestamptz,uuid)'),
  ('club_list_glow_finance_report','public.club_list_glow_finance_report(uuid,timestamptz,timestamptz,uuid)'),
  ('club_list_finance_commerce_category_report_secure','public.club_list_finance_commerce_category_report_secure(uuid,timestamptz,timestamptz,uuid)'),
  ('club_list_finance_madhouse_balance_secure','public.club_list_finance_madhouse_balance_secure(uuid,timestamptz,timestamptz)'),
  ('club_finance_member_counts_secure','public.club_finance_member_counts_secure(uuid)')
)
select required.name, required.signature,
  p.oid::regprocedure as actual_signature,
  pg_get_function_identity_arguments(p.oid) as actual_arguments,
  p.proargnames as argument_names,
  p.prosecdef as security_definer,
  p.proconfig as function_settings,
  coalesce(has_function_privilege('authenticated',p.oid,'EXECUTE'),false) as authenticated_can_execute,
  coalesce(has_function_privilege('anon',p.oid,'EXECUTE'),false) as anon_can_execute,
  pg_get_functiondef(p.oid) as function_definition
from required
left join pg_proc p on p.oid=to_regprocedure(required.signature)
order by required.name;

-- Check the source relations and exact columns referenced by the finance
-- projections. Missing entries distinguish schema drift from RPC privileges.
select required.table_name, required.column_name,
  exists(select 1 from information_schema.columns c
    where c.table_schema='public' and c.table_name=required.table_name
      and c.column_name=required.column_name) as column_exists
from (values
  ('club_orders','id'),('club_orders','organisation_id'),('club_orders','location_id'),
  ('club_orders','status'),('club_orders','subtotal_minor'),('club_orders','discount_minor'),
  ('club_orders','total_minor'),('club_orders','currency'),('club_orders','channel'),('club_orders','created_at'),
  ('club_order_items','id'),('club_order_items','order_id'),('club_order_items','organisation_id'),
  ('club_order_items','product_name'),('club_order_items','quantity'),('club_order_items','line_total_minor'),
  ('club_order_items','reporting_category'),('club_payments','id'),('club_payments','organisation_id'),
  ('club_payments','order_id'),('club_payments','method'),('club_payments','amount_minor'),
  ('club_payments','currency'),('club_payments','status'),('club_payments','stripe_merchant_entity'),
  ('club_payments','created_at'),('club_refunds','id'),('club_refunds','order_id'),
  ('club_refunds','organisation_id'),('club_refunds','amount_minor'),('club_refunds','created_at'),
  ('club_refund_line_allocations','organisation_id'),('club_refund_line_allocations','refund_id'),
  ('club_refund_line_allocations','order_item_id'),('club_refund_line_allocations','amount_minor'),
  ('club_glow_sales','id'),('club_glow_sales','organisation_id'),('club_glow_sales','location_id'),
  ('club_glow_sales','amount_minor'),('club_glow_sales','status'),('club_glow_sales','created_at'),
  ('club_glow_sales','tender_type'),('club_glow_sales','minutes'),
  ('club_balance_accounts','id'),('club_balance_accounts','organisation_id'),('club_balance_accounts','currency'),('club_balance_accounts','status'),
  ('club_balance_entries','account_id'),('club_balance_entries','organisation_id'),('club_balance_entries','entry_type'),
  ('club_balance_entries','amount_delta_minor'),('club_balance_entries','created_at'),
  ('club_memberships','id'),('club_memberships','organisation_id'),('club_memberships','product_id'),
  ('club_memberships','status'),('club_memberships','starts_at'),('club_memberships','ends_at'),
  ('club_membership_holders','organisation_id'),('club_membership_holders','membership_id'),
  ('club_membership_holders','user_id'),('club_membership_holders','customer_id'),
  ('club_products','id'),('club_products','organisation_id'),('club_products','kind'),
  ('club_customers','id'),('club_customers','organisation_id'),('club_customers','user_id'),
  ('club_customers','preferred_location_id'),('club_members','organisation_id'),
  ('club_members','user_id'),('club_members','preferred_location_id'),
  ('club_locations','id'),('club_locations','organisation_id'),('club_locations','name'),('club_locations','active')
) as required(table_name,column_name)
order by required.table_name,required.column_name;

-- Function signatures can exist while the expected role grants have drifted.
select p.oid::regprocedure as signature, p.prosecdef as security_definer,
  has_function_privilege('authenticated',p.oid,'EXECUTE') as authenticated_can_execute,
  has_function_privilege('anon',p.oid,'EXECUTE') as anon_can_execute,
  coalesce(array_to_string(p.proacl,','),'default ACL') as raw_acl
from pg_proc p join pg_namespace n on n.oid=p.pronamespace
where n.nspname='public' and p.proname in (
  'club_list_finance_reconciliation','club_list_glow_finance_report',
  'club_list_finance_commerce_category_report_secure','club_list_finance_madhouse_balance_secure',
  'club_finance_member_counts_secure'
)
order by p.proname,p.oid::regprocedure::text;
