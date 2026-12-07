-- Keep the isolated membership-management capability aligned with the
-- application role map. Apply only to the explicitly approved environment.
begin;

alter table public.club_staff_permission_overrides
  drop constraint if exists club_staff_permission_overrides_capability_check;
alter table public.club_staff_permission_overrides
  add constraint club_staff_permission_overrides_capability_check check (capability in (
    'members.view','members.create','members.link_account','memberships.assign','memberships.end_immediately',
    'payments.take','payments.record_cash','refunds.issue','refunds.approve','cash.reconcile',
    'inventory.adjust','commerce.stock_remove','members.import','staff.permissions_manage','induction.manage_policy',
    'induction.perform','classes.manage','services.manage','supplier.catalogue_manage','supplier.orders_manage',
    'supplier.receive','commerce.pricing_manage','commerce.collections_manage','finance.view','finance.manage',
    'staff.work_submit','staff.work_review','finance.export','memberships.manage'
  ));

create or replace function public.club_capabilities_for_role(p_role text)
returns text[] language sql immutable set search_path=pg_catalog,public as $$
  select case
    when p_role in ('owner','gym_admin') then array[
      'members.view','members.create','members.link_account','memberships.assign','memberships.end_immediately',
      'payments.take','payments.record_cash','refunds.issue','refunds.approve','cash.reconcile',
      'inventory.adjust','commerce.stock_remove','members.import','staff.permissions_manage',
      'induction.manage_policy','induction.perform','classes.manage','services.manage',
      'supplier.catalogue_manage','supplier.orders_manage','supplier.receive','commerce.pricing_manage',
      'commerce.collections_manage','finance.view','finance.manage','staff.work_submit','staff.work_review',
      'finance.export','memberships.manage'
    ]::text[]
    when p_role in ('gym_staff','trainer') then array[
      'members.view','members.create','members.link_account','memberships.assign',
      'payments.take','payments.record_cash','refunds.issue','inventory.adjust','commerce.stock_remove',
      'induction.perform','classes.manage','services.manage','supplier.orders_manage','supplier.receive',
      'commerce.collections_manage','staff.work_submit'
    ]::text[]
    else '{}'::text[]
  end;
$$;

revoke all on function public.club_capabilities_for_role(text) from public,anon,authenticated;

commit;
