-- Run only after applying the corresponding migration and confirming its postflight.
begin;
do $register$
declare
  v_name constant text:='supabase/migrations/2026-12-21-club-membership-household-management-search-role.sql';
  v_checksum constant text:='7d52934c5c033a39def41ee4c9dc80df49be6fe2bf636900e690ac95ab99da9d';
  v_existing text;
begin
  if to_regprocedure('public.club_search_membership_household_candidates(uuid,uuid,text,integer)') is null
     or to_regprocedure('public.club_set_membership_household_member(uuid,uuid,uuid,text,text,text)') is null
     or position('holder_customer.user_id=auth.uid()' in pg_get_functiondef('public.club_prepare_existing_member_stripe_card_setup(uuid,uuid,uuid,text)'::regprocedure))=0
     or position('role_updated' in pg_get_functiondef('public.club_set_membership_household_member(uuid,uuid,uuid,text,text,text)'::regprocedure))=0
     or to_regprocedure('public.club_list_my_madhouse_stripe_flows(uuid)') is null
     or to_regprocedure('public.club_record_madhouse_stripe_cancellation(uuid,uuid,text,text,timestamptz,text)') is null
     or to_regprocedure('public.club_get_scheduled_madhouse_stripe_cancellation(uuid,uuid)') is null
     or to_regprocedure('public.club_reverse_madhouse_stripe_cancellation(uuid,uuid)') is null
     or position('Synthetic acceptance members cannot create provider payment sessions' in pg_get_functiondef('public.club_prepare_existing_member_stripe_card_setup(uuid,uuid,uuid,text)'::regprocedure))=0
     or has_function_privilege('anon','public.club_search_membership_household_candidates(uuid,uuid,text,integer)','EXECUTE')
     or not has_function_privilege('authenticated','public.club_search_membership_household_candidates(uuid,uuid,text,integer)','EXECUTE')
     or has_function_privilege('anon','public.club_list_my_madhouse_stripe_flows(uuid)','EXECUTE')
     or not has_function_privilege('authenticated','public.club_list_my_madhouse_stripe_flows(uuid)','EXECUTE')
     or has_function_privilege('anon','public.club_prepare_existing_member_stripe_card_setup(uuid,uuid,uuid,text)','EXECUTE')
     or not has_function_privilege('authenticated','public.club_prepare_existing_member_stripe_card_setup(uuid,uuid,uuid,text)','EXECUTE')
     or has_function_privilege('anon','public.club_record_madhouse_stripe_cancellation(uuid,uuid,text,text,timestamptz,text)','EXECUTE')
     or has_function_privilege('anon','public.club_get_scheduled_madhouse_stripe_cancellation(uuid,uuid)','EXECUTE')
     or has_function_privilege('anon','public.club_reverse_madhouse_stripe_cancellation(uuid,uuid)','EXECUTE')
     or not has_function_privilege('authenticated','public.club_record_madhouse_stripe_cancellation(uuid,uuid,text,text,timestamptz,text)','EXECUTE')
     or not has_function_privilege('authenticated','public.club_get_scheduled_madhouse_stripe_cancellation(uuid,uuid)','EXECUTE')
     or not has_function_privilege('authenticated','public.club_reverse_madhouse_stripe_cancellation(uuid,uuid)','EXECUTE') then
    raise exception 'Household/payment workflow postflight failed; no ledger marker was registered';
  end if;
  select checksum into v_existing from public.r12_schema_migrations where migration_name=v_name;
  if v_existing is not null and v_existing is distinct from v_checksum then
    raise exception 'Household/payment workflow migration checksum differs from the committed source';
  end if;
  insert into public.r12_schema_migrations(migration_name,checksum,source,note)
  values(v_name,v_checksum,'manual-forward-release','Secure tenant-scoped household search and classification updates; member-owned Stripe Setup Checkout')
  on conflict(migration_name) do nothing;
  if not exists(select 1 from public.r12_schema_migrations where migration_name=v_name and checksum=v_checksum) then
    raise exception 'Household/payment workflow ledger registration failed';
  end if;
end;
$register$;
commit;
