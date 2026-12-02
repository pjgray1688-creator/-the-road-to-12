-- Read-only, independent postflight for 2026-12-02-club-customer-orders-workflow.sql.
do $verify$
begin
  if to_regprocedure('public.club_management_list_orders_secure(uuid,text,text,uuid,integer)') is null
    or to_regprocedure('public.club_list_supplier_demand(uuid)') is null
    or to_regprocedure('public.club_list_collection_shelf_queue(uuid,uuid)') is null
    or to_regprocedure('public.club_create_supplier_order_batch(uuid,uuid)') is null
    or to_regprocedure('public.club_list_supplier_batch_receipts(uuid,uuid)') is null
    or to_regprocedure('public.club_collect_supplier_demand(uuid,uuid)') is null
    or to_regprocedure('public.club_cancel_supplier_demand_for_order_status()') is null then
    raise exception 'Customer-order workflow functions are incomplete';
  end if;
  if not has_function_privilege('authenticated','public.club_management_list_orders_secure(uuid,text,text,uuid,integer)','EXECUTE')
    or has_function_privilege('anon','public.club_management_list_orders_secure(uuid,text,text,uuid,integer)','EXECUTE')
    or not has_function_privilege('authenticated','public.club_list_supplier_demand(uuid)','EXECUTE')
    or has_function_privilege('anon','public.club_list_supplier_demand(uuid)','EXECUTE')
    or not has_function_privilege('authenticated','public.club_list_collection_shelf_queue(uuid,uuid)','EXECUTE')
    or has_function_privilege('anon','public.club_list_collection_shelf_queue(uuid,uuid)','EXECUTE')
    or not has_function_privilege('authenticated','public.club_create_supplier_order_batch(uuid,uuid)','EXECUTE')
    or has_function_privilege('anon','public.club_create_supplier_order_batch(uuid,uuid)','EXECUTE')
    or not has_function_privilege('authenticated','public.club_list_supplier_batch_receipts(uuid,uuid)','EXECUTE')
    or has_function_privilege('anon','public.club_list_supplier_batch_receipts(uuid,uuid)','EXECUTE')
    or not has_function_privilege('authenticated','public.club_collect_supplier_demand(uuid,uuid)','EXECUTE')
    or has_function_privilege('anon','public.club_collect_supplier_demand(uuid,uuid)','EXECUTE')
    or has_function_privilege('authenticated','public.club_cancel_supplier_demand_for_order_status()','EXECUTE') then
    raise exception 'Customer-order workflow RPC grants are unsafe';
  end if;
  if exists(select 1 from pg_class c join pg_namespace n on n.oid=c.relnamespace
    where n.nspname='public' and c.relname in ('club_supplier_demand','club_supplier_order_batches','club_supplier_order_batch_lines','club_supplier_receipts','club_supplier_receipt_lines','club_supplier_allocations')
    and (not c.relrowsecurity or has_table_privilege('authenticated',c.oid,'select') or has_table_privilege('anon',c.oid,'select'))) then
    raise exception 'Supplier operational tables are not privately restricted';
  end if;
  if not exists(select 1 from pg_trigger t join pg_class c on c.oid=t.tgrelid join pg_namespace n on n.oid=c.relnamespace
    where n.nspname='public' and c.relname='club_orders' and t.tgname='club_cancel_supplier_demand_on_order_status' and not t.tgisinternal and t.tgenabled='O') then
    raise exception 'Supplier demand cancellation trigger is missing or disabled';
  end if;
end;
$verify$;

with required(name) as (values
  ('club_management_list_orders_secure(uuid,text,text,uuid,integer)'),
  ('club_list_supplier_demand(uuid)'),
  ('club_create_supplier_order_batch(uuid,uuid)'),
  ('club_list_collection_shelf_queue(uuid,uuid)'),
  ('club_list_supplier_batch_receipts(uuid,uuid)'),
  ('club_collect_supplier_demand(uuid,uuid)'),
  ('club_cancel_supplier_demand_for_order_status()')
)
select name, to_regprocedure('public.'||name) is not null as present
from required order by name;

select p.oid::regprocedure as function,
  has_function_privilege('authenticated',p.oid,'execute') as authenticated_execute,
  has_function_privilege('anon',p.oid,'execute') as anon_execute,
  p.prosecdef as security_definer,
  p.proconfig as settings
from pg_proc p join pg_namespace n on n.oid=p.pronamespace
where n.nspname='public' and p.proname in (
  'club_management_list_orders_secure','club_list_supplier_demand','club_list_collection_shelf_queue',
  'club_list_supplier_batch_receipts','club_collect_supplier_demand','club_cancel_supplier_demand_for_order_status'
) order by p.proname;

select c.relname as table_name,c.relrowsecurity as row_level_security,
  has_table_privilege('authenticated',c.oid,'select') as authenticated_select,
  has_table_privilege('anon',c.oid,'select') as anon_select
from pg_class c join pg_namespace n on n.oid=c.relnamespace
where n.nspname='public' and c.relname in (
  'club_supplier_demand','club_supplier_order_batches','club_supplier_order_batch_lines',
  'club_supplier_receipts','club_supplier_receipt_lines','club_supplier_allocations'
) order by c.relname;

select t.tgname,t.tgenabled,p.oid::regprocedure as trigger_function
from pg_trigger t join pg_class c on c.oid=t.tgrelid join pg_namespace n on n.oid=c.relnamespace
join pg_proc p on p.oid=t.tgfoid
where n.nspname='public' and c.relname='club_orders' and not t.tgisinternal
  and t.tgname='club_cancel_supplier_demand_on_order_status';

select migration_name,checksum,source,applied_at
from public.r12_schema_migrations
where migration_name='supabase/migrations/2026-12-02-club-customer-orders-workflow.sql';
