-- Repair the two confirmed stale ON CONFLICT targets in the active Stripe
-- commerce finalisation path. This does not change payment or order rows.
begin;

do $repair$
declare
  required record;
  index_oid oid;
  index_table oid;
  is_unique boolean;
  is_valid boolean;
  key_count integer;
  attribute_count integer;
  has_predicate boolean;
  actual_columns text[];
  actual_predicate text;
  fn_oid oid;
  before_fn pg_proc%rowtype;
  after_fn pg_proc%rowtype;
  definition text;
  patched text;
  old_count integer;
  correct_count integer;
begin
  -- Validate the exact backing partial unique indexes before editing the
  -- active function definitions.
  for required in
    select * from (values
      ('public.club_stock_movements_idempotency_unique', 'public.club_stock_movements', array['organisation_id','idempotency_key']::text[], 'idempotency_keyisnotnull'),
      ('public.club_service_transactions_order_item_uq', 'public.club_service_transactions', array['commerce_order_item_id']::text[], 'commerce_order_item_idisnotnull'),
      ('public.club_supplier_demand_order_item_uq', 'public.club_supplier_demand', array['order_item_id']::text[], 'order_item_idisnotnull')
    ) as expected(index_name, table_name, columns_expected, predicate_expected)
  loop
    index_oid := to_regclass(required.index_name);
    if index_oid is null then
      raise exception 'Stripe conflict repair preflight: required unique index is missing';
    end if;
    select i.indrelid, i.indisunique, i.indisvalid, i.indnkeyatts, i.indnatts, i.indpred is not null
      into index_table, is_unique, is_valid, key_count, attribute_count, has_predicate
    from pg_index i where i.indexrelid=index_oid;
    if index_table is distinct from to_regclass(required.table_name)
      or not is_unique or not is_valid
      or key_count <> cardinality(required.columns_expected)
      or attribute_count <> key_count or not has_predicate then
      raise exception 'Stripe conflict repair preflight: unique index properties differ';
    end if;
    select array_agg(a.attname::text order by k.ordinality)
      into actual_columns
    from pg_index i
    cross join lateral unnest(i.indkey::smallint[]) with ordinality as k(attnum, ordinality)
    left join pg_attribute a on a.attrelid=i.indrelid and a.attnum=k.attnum
    where i.indexrelid=index_oid and k.ordinality<=i.indnkeyatts;
    if actual_columns is distinct from required.columns_expected then
      raise exception 'Stripe conflict repair preflight: unique index columns differ';
    end if;
    select pg_get_expr(i.indpred,i.indrelid) into actual_predicate
      from pg_index i where i.indexrelid=index_oid;
    actual_predicate := lower(regexp_replace(actual_predicate,'[[:space:]()"]','','g'));
    if actual_predicate is distinct from required.predicate_expected then
      raise exception 'Stripe conflict repair preflight: unique index predicate differs';
    end if;
  end loop;

  -- The purchased service-credit trigger uses a full (non-partial) unique
  -- constraint, so its existing target is valid and needs no change.
  if not exists (
    select 1
    from pg_index i
    where i.indrelid=to_regclass('public.club_service_credit_lots')
      and i.indisunique and i.indisvalid and i.indpred is null
      and i.indnkeyatts=2 and i.indnatts=2
      and (
        select array_agg(a.attname::text order by k.ordinality)
        from unnest(i.indkey::smallint[]) with ordinality as k(attnum, ordinality)
        left join pg_attribute a on a.attrelid=i.indrelid and a.attnum=k.attnum
        where k.ordinality<=i.indnkeyatts
      ) = array['organisation_id','idempotency_key']::text[]
  ) then
    raise exception 'Stripe conflict repair preflight: service-credit lot unique constraint is missing or differs';
  end if;
  if to_regprocedure('public.club_grant_purchased_service_package()') is null
    or not exists (
      select 1 from pg_trigger t
      where t.tgrelid=to_regclass('public.club_service_transactions')
        and t.tgfoid=to_regprocedure('public.club_grant_purchased_service_package()')
        and not t.tgisinternal and t.tgenabled<>'D'
    ) then
    raise exception 'Stripe conflict repair preflight: purchased service-credit trigger is missing or disabled';
  end if;
  if (select pg_get_functiondef(to_regprocedure('public.club_grant_purchased_service_package()')))
      !~* 'on conflict\s*\(\s*organisation_id\s*,\s*idempotency_key\s*\)\s*do nothing' then
    raise exception 'Stripe conflict repair preflight: service-credit trigger target differs';
  end if;

  -- Repair only the confirmed service-transaction target. Accept an already
  -- corrected definition so the SQL is safe to rerun.
  fn_oid := to_regprocedure('public.club_finalize_paid_order(uuid,uuid)');
  if fn_oid is null then raise exception 'Stripe conflict repair: paid-order finaliser is missing'; end if;
  select * into before_fn from pg_proc where oid=fn_oid;
  definition := pg_get_functiondef(fn_oid);
  select count(*) into old_count from regexp_matches(definition,
    'on conflict\s*\(\s*commerce_order_item_id\s*\)\s*do nothing','gi');
  select count(*) into correct_count from regexp_matches(definition,
    'on conflict\s*\(\s*commerce_order_item_id\s*\)\s*where\s+commerce_order_item_id\s+is\s+not\s+null\s+do nothing','gi');
  if old_count=1 and correct_count=0 then
    patched := regexp_replace(definition,
      'on conflict\s*\(\s*commerce_order_item_id\s*\)\s*do nothing',
      'ON CONFLICT (commerce_order_item_id) WHERE commerce_order_item_id IS NOT NULL DO NOTHING','gi');
    execute patched;
  elsif old_count<>0 or correct_count<>1 then
    raise exception 'Stripe conflict repair: finaliser target is unexpected; no safe replacement made';
  end if;

  -- Verify stock idempotency remained in the known-good state as part of the
  -- same active finaliser definition.
  select pg_get_functiondef(fn_oid) into definition;
  select count(*) into correct_count from regexp_matches(definition,
    'on conflict\s*\(\s*organisation_id\s*,\s*idempotency_key\s*\)\s*where\s+idempotency_key\s+is\s+not\s+null\s+do nothing','gi');
  if correct_count<>1 then
    raise exception 'Stripe conflict repair: stock movement target is not in the verified state';
  end if;

  select * into after_fn from pg_proc where oid=fn_oid;
  if after_fn.proowner is distinct from before_fn.proowner
    or after_fn.prosecdef is distinct from before_fn.prosecdef
    or after_fn.proconfig is distinct from before_fn.proconfig
    or after_fn.proacl is distinct from before_fn.proacl
    or after_fn.prolang is distinct from before_fn.prolang
    or after_fn.proargtypes is distinct from before_fn.proargtypes
    or after_fn.prorettype is distinct from before_fn.prorettype
    or after_fn.provolatile is distinct from before_fn.provolatile
    or after_fn.proparallel is distinct from before_fn.proparallel then
    raise exception 'Stripe conflict repair: finaliser security metadata changed';
  end if;

  -- Repair only the confirmed supplier-demand target, retaining the function's
  -- existing body and metadata otherwise.
  fn_oid := to_regprocedure('public.club_create_supplier_demand_for_order(uuid)');
  if fn_oid is null then raise exception 'Stripe conflict repair: supplier-demand function is missing'; end if;
  select * into before_fn from pg_proc where oid=fn_oid;
  definition := pg_get_functiondef(fn_oid);
  select count(*) into old_count from regexp_matches(definition,
    'on conflict\s*\(\s*order_item_id\s*\)\s*do nothing','gi');
  select count(*) into correct_count from regexp_matches(definition,
    'on conflict\s*\(\s*order_item_id\s*\)\s*where\s+order_item_id\s+is\s+not\s+null\s*do nothing','gi');
  if old_count=1 and correct_count=0 then
    patched := regexp_replace(definition,
      'on conflict\s*\(\s*order_item_id\s*\)\s*do nothing',
      'ON CONFLICT (order_item_id) WHERE order_item_id IS NOT NULL DO NOTHING','gi');
    execute patched;
  elsif old_count<>0 or correct_count<>1 then
    raise exception 'Stripe conflict repair: supplier-demand target is unexpected; no safe replacement made';
  end if;

  select * into after_fn from pg_proc where oid=fn_oid;
  if after_fn.proowner is distinct from before_fn.proowner
    or after_fn.prosecdef is distinct from before_fn.prosecdef
    or after_fn.proconfig is distinct from before_fn.proconfig
    or after_fn.proacl is distinct from before_fn.proacl
    or after_fn.prolang is distinct from before_fn.prolang
    or after_fn.proargtypes is distinct from before_fn.proargtypes
    or after_fn.prorettype is distinct from before_fn.prorettype
    or after_fn.provolatile is distinct from before_fn.provolatile
    or after_fn.proparallel is distinct from before_fn.proparallel then
    raise exception 'Stripe conflict repair: supplier-demand security metadata changed';
  end if;

  -- Explicit post-application assertions against the active definitions.
  if (select pg_get_functiondef(to_regprocedure('public.club_finalize_paid_order(uuid,uuid)')))
       !~* 'on conflict\s*\(\s*commerce_order_item_id\s*\)\s*where\s+commerce_order_item_id\s+is\s+not\s+null\s+do nothing'
    or (select pg_get_functiondef(to_regprocedure('public.club_create_supplier_demand_for_order(uuid)')))
       !~* 'on conflict\s*\(\s*order_item_id\s*\)\s*where\s+order_item_id\s+is\s+not\s+null\s*do nothing' then
    raise exception 'Stripe conflict repair postflight failed';
  end if;
end;
$repair$;

commit;
