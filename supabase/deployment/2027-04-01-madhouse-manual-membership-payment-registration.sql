-- Register only after the 2027-04-01 postflight succeeds.
begin;
set local statement_timeout='30s';
do $register$
declare
  v_name constant text:='supabase/migrations/2027-04-01-madhouse-manual-membership-payment-allocations.sql';
  v_checksum constant text:='df63322840bb8df42bd00734d899c6943931938da1e0591e922e7a5eda77c103';
  v_existing text;
begin
  if to_regclass('public.r12_schema_migrations') is null then raise exception 'Migration ledger is missing'; end if;
  if to_regclass('public.club_manual_membership_payment_receipts') is null
    or to_regclass('public.club_manual_membership_payment_allocations') is null then
    raise exception 'Manual membership payment schema is missing';
  end if;
  if position('membership.manual_payment_allocated' in pg_get_functiondef(
    'public.club_record_manual_membership_payment_allocation(uuid,uuid,uuid,uuid,text,integer,integer,date,date,date,text,text,text)'::regprocedure))=0
    or position('manual_allocation' in pg_get_functiondef('public.club_get_membership_management_detail(uuid,uuid)'::regprocedure))=0
    or to_regprocedure('public.club_list_member_membership_management_details(uuid,uuid)') is null then
    raise exception 'Manual payment allocation postflight failed; no registration was written';
  end if;
  select checksum into v_existing from public.r12_schema_migrations where migration_name=v_name;
  if v_existing is not null and v_existing<>v_checksum then raise exception 'Migration name has a different registered checksum'; end if;
  insert into public.r12_schema_migrations(migration_name,checksum,source,note)
  values(v_name,v_checksum,'manual-forward-release','Atomic staff recording of already-received payments and non-duplicating membership allocations; no provider collections are created or changed')
  on conflict(migration_name) do nothing;
end $register$;
commit;

select migration_name,checksum,source,applied_at from public.r12_schema_migrations
where migration_name='supabase/migrations/2027-04-01-madhouse-manual-membership-payment-allocations.sql';
