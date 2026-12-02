-- Read-only permission/schema preflight for the GoCardless reconciliation
-- membership-choice query. This returns no customer or membership records.
select
  has_schema_privilege('service_role','public','USAGE') as service_role_can_use_public,
  table_name,
  has_table_privilege('service_role',format('public.%I',table_name),'SELECT') as service_role_can_select,
  c.relrowsecurity as row_level_security_enabled
from (values
  ('club_memberships'),
  ('club_membership_holders'),
  ('club_customers'),
  ('club_products'),
  ('club_membership_billing_arrangements'),
  ('club_membership_billing_obligations'),
  ('club_membership_billing_payments')
) as required(table_name)
left join pg_class c on c.oid=to_regclass(format('public.%I',required.table_name))
order by table_name;

select
  required.table_name,
  required.column_name,
  exists (
    select 1 from information_schema.columns col
    where col.table_schema='public'
      and col.table_name=required.table_name
      and col.column_name=required.column_name
  ) as column_exists
from (values
  ('club_memberships','id'),
  ('club_memberships','organisation_id'),
  ('club_memberships','product_id'),
  ('club_memberships','status'),
  ('club_membership_holders','organisation_id'),
  ('club_membership_holders','membership_id'),
  ('club_membership_holders','user_id'),
  ('club_customers','organisation_id'),
  ('club_customers','id'),
  ('club_customers','user_id'),
  ('club_customers','display_name'),
  ('club_products','organisation_id'),
  ('club_products','id'),
  ('club_products','name')
) as required(table_name,column_name)
order by table_name,column_name;
