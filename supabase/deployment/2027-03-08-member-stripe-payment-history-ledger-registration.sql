-- Register only after applying the migration and reviewing its postflight.
begin;
do $register$
declare
  v_name constant text:='supabase/migrations/2027-03-08-member-stripe-payment-history.sql';
  v_checksum constant text:='c3f25085cd3edb68bf63851299aed591ae4ea89952b8a3d60cea36c43456cc9c';
  v_existing text;
  v_definition text;
begin
  if to_regclass('public.r12_schema_migrations') is null then raise exception 'R12 deployment ledger is unavailable'; end if;
  select pg_get_functiondef(to_regprocedure('public.club_list_customer_stripe_transactions(uuid,uuid)')) into v_definition;
  if v_definition is null or position('payments.take' in v_definition)=0 or position('finance.view' in v_definition)=0
    or position('t.organisation_id=p_organisation_id' in v_definition)=0
    or position('t.customer_id=p_customer_id' in v_definition)=0
    or position('not t.r12_duplicate' in v_definition)=0
    or not has_function_privilege('authenticated','public.club_list_customer_stripe_transactions(uuid,uuid)','EXECUTE')
    or has_function_privilege('anon','public.club_list_customer_stripe_transactions(uuid,uuid)','EXECUTE') then
    raise exception 'Member Stripe history postflight failed; no marker was registered';
  end if;
  select checksum into v_existing from public.r12_schema_migrations where migration_name=v_name;
  if v_existing is not null and v_existing<>v_checksum then raise exception 'Member Stripe history checksum mismatch'; end if;
  insert into public.r12_schema_migrations(migration_name,checksum,source,note)
  values(v_name,v_checksum,'manual-forward-release','Add capability-gated member-scoped Stripe history to account activity')
  on conflict(migration_name) do nothing;
end;
$register$;
commit;
