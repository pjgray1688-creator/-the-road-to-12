-- Run only after the matching forward migration and its postflight succeed.
begin;
do $register$
declare
  v_name constant text:='supabase/migrations/2026-12-21-00-madhouse-stripe-arrangement-binding-compat.sql';
  v_checksum constant text:='79ed902400496166097f9b247f5cb91317aed5dacdd57caf78908f61d089e5c9';
  v_existing text;
begin
  if to_regclass('public.club_membership_billing_arrangements') is null
     or not exists(select 1 from information_schema.columns where table_schema='public' and table_name='club_membership_billing_arrangements' and column_name='stripe_account_id')
     or not exists(select 1 from information_schema.columns where table_schema='public' and table_name='club_membership_billing_arrangements' and column_name='stripe_merchant_entity')
     or not exists(select 1 from pg_constraint where conrelid='public.club_membership_billing_arrangements'::regclass and conname='club_membership_billing_arrangements_stripe_binding_ck') then
    raise exception 'Stripe arrangement binding migration postflight is incomplete';
  end if;
  select checksum into v_existing from public.r12_schema_migrations where migration_name=v_name;
  if v_existing is not null and v_existing is distinct from v_checksum then
    raise exception 'Stripe arrangement binding migration ledger checksum differs from the committed source';
  end if;
  insert into public.r12_schema_migrations(migration_name,checksum,source,note)
  values(v_name,v_checksum,'manual-forward-release','Adds guarded Stripe merchant/account binding columns populated only from exact Madhouse membership, payer, and subscription matches in join requests or existing-member payment flows; no provider collection is changed')
  on conflict(migration_name) do nothing;
  if not exists(select 1 from public.r12_schema_migrations where migration_name=v_name and checksum=v_checksum) then
    raise exception 'Stripe arrangement binding ledger registration failed';
  end if;
end;
$register$;
commit;
