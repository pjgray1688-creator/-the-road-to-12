-- Run only after the migration and independent postflight have succeeded.
-- This records the exact reviewed file checksum; it does not execute the migration.
begin;
do $preflight$
declare existing text;
begin
  if to_regclass('public.r12_schema_migrations') is null then raise exception 'R12 migration ledger is missing'; end if;
  if to_regprocedure('public.club_management_list_orders_secure(uuid,text,text,uuid,integer)') is null
    or to_regprocedure('public.club_list_supplier_demand(uuid)') is null
    or to_regprocedure('public.club_create_supplier_order_batch(uuid,uuid)') is null
    or to_regprocedure('public.club_list_collection_shelf_queue(uuid,uuid)') is null
    or to_regprocedure('public.club_list_supplier_batch_receipts(uuid,uuid)') is null
    or to_regprocedure('public.club_collect_supplier_demand(uuid,uuid)') is null then
    raise exception 'Customer-order workflow postflight objects are missing';
  end if;
  select checksum into existing from public.r12_schema_migrations
  where migration_name='supabase/migrations/2026-12-02-club-customer-orders-workflow.sql';
  if existing is not null and existing<>'4bea8a9e9bf832534bd9a2b3952ad858e578294748c971c3bad6735ec3454a89' then raise exception 'Customer-orders migration checksum mismatch'; end if;
end;
$preflight$;
insert into public.r12_schema_migrations(migration_name,checksum,source,note)
values ('supabase/migrations/2026-12-02-club-customer-orders-workflow.sql','4bea8a9e9bf832534bd9a2b3952ad858e578294748c971c3bad6735ec3454a89','manual-supabase-sql-editor','Customer orders and supplier fulfilment workflow release')
on conflict (migration_name) do nothing;
do $verify$
begin
  if not exists(select 1 from public.r12_schema_migrations where migration_name='supabase/migrations/2026-12-02-club-customer-orders-workflow.sql' and checksum='4bea8a9e9bf832534bd9a2b3952ad858e578294748c971c3bad6735ec3454a89') then
    raise exception 'Customer-orders migration ledger verification failed';
  end if;
end;
$verify$;
select migration_name,checksum,source,applied_at,note from public.r12_schema_migrations
where migration_name='supabase/migrations/2026-12-02-club-customer-orders-workflow.sql';
commit;
