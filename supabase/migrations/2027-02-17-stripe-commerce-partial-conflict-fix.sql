-- Fix partial-index conflict inference in Stripe commerce paid-order handling.
-- This forward migration preserves existing tables, indexes and business rules.
do $$
declare
  idx record;
  index_oid oid;
  index_unique boolean;
  index_valid boolean;
  index_key_count integer;
  index_total_count integer;
  index_table oid;
  index_columns text[];
  index_predicate text;
  index_has_predicate boolean;
  definition text;
  patched text;
  before_fn pg_proc%rowtype;
  after_fn pg_proc%rowtype;
begin
  -- Verify each backing partial unique index by catalog properties, not name alone.
  for idx in
    select * from (values
      ('public.club_stock_movements_idempotency_unique', 'public.club_stock_movements', array['organisation_id','idempotency_key']::text[], 'idempotency_keyisnotnull'),
      ('public.club_service_transactions_order_item_uq', 'public.club_service_transactions', array['commerce_order_item_id']::text[], 'commerce_order_item_idisnotnull'),
      ('public.club_supplier_demand_order_item_uq', 'public.club_supplier_demand', array['order_item_id']::text[], 'order_item_idisnotnull')
    ) as expected(index_name, table_name, key_columns, predicate_norm)
  loop
    index_oid := to_regclass(idx.index_name);
    if index_oid is null then
      raise exception 'Stripe conflict migration: required commerce idempotency index is missing';
    end if;

    select i.indisunique, i.indisvalid, i.indnkeyatts, i.indnatts, i.indrelid, i.indpred is not null
      into index_unique, index_valid, index_key_count, index_total_count, index_table, index_has_predicate
      from pg_index i
     where i.indexrelid = index_oid;

    if not index_unique or not index_valid
       or index_table is distinct from to_regclass(idx.table_name)
       or index_key_count <> cardinality(idx.key_columns)
       or index_total_count <> index_key_count
       or not index_has_predicate then
      raise exception 'Stripe conflict migration: commerce idempotency index definition differs';
    end if;

    select array_agg(a.attname order by key.ordinality)
      into index_columns
      from pg_index i
      cross join lateral unnest(i.indkey::smallint[]) with ordinality as key(attnum, ordinality)
      left join pg_attribute a on a.attrelid = i.indrelid and a.attnum = key.attnum
     where i.indexrelid = index_oid
       and key.ordinality <= i.indnkeyatts;
    if index_columns is distinct from idx.key_columns then
      raise exception 'Stripe conflict migration: commerce idempotency index columns differ';
    end if;

    select pg_get_expr(i.indpred, i.indrelid)
      into index_predicate
      from pg_index i
     where i.indexrelid = index_oid;
    index_predicate := lower(regexp_replace(index_predicate, '[[:space:]()"]', '', 'g'));
    if index_predicate is distinct from idx.predicate_norm then
      raise exception 'Stripe conflict migration: commerce idempotency index predicate differs';
    end if;
  end loop;

  -- Finaliser: stock and service idempotency indexes are both partial indexes.
  select * into before_fn
    from pg_proc
   where oid = 'public.club_finalize_paid_order(uuid,uuid)'::regprocedure;
  definition := pg_get_functiondef(before_fn.oid);
  patched := definition;
  if patched ~* 'on conflict\s*\(organisation_id\s*,\s*idempotency_key\s*\)\s*do nothing' then
    patched := regexp_replace(
      patched,
      'on conflict\s*\(organisation_id\s*,\s*idempotency_key\s*\)\s*do nothing',
      'ON CONFLICT (organisation_id,idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING',
      'gi'
    );
  end if;
  if patched ~* 'on conflict\s*\(commerce_order_item_id\s*\)\s*do nothing' then
    patched := regexp_replace(
      patched,
      'on conflict\s*\(commerce_order_item_id\s*\)\s*do nothing',
      'ON CONFLICT (commerce_order_item_id) WHERE commerce_order_item_id IS NOT NULL DO NOTHING',
      'gi'
    );
  end if;
  if patched !~* 'on conflict\s*\(organisation_id\s*,\s*idempotency_key\s*\)\s*where\s+idempotency_key\s+is\s+not\s+null\s+do nothing'
     or patched !~* 'on conflict\s*\(commerce_order_item_id\s*\)\s*where\s+commerce_order_item_id\s+is\s+not\s+null\s+do nothing' then
    raise exception 'Stripe conflict migration: expected finaliser conflict targets were not found';
  end if;
  if patched <> definition then
    execute patched;
    select * into after_fn from pg_proc where oid = before_fn.oid;
    if after_fn.proowner is distinct from before_fn.proowner
       or after_fn.prosecdef is distinct from before_fn.prosecdef
       or after_fn.proconfig is distinct from before_fn.proconfig
       or after_fn.proacl is distinct from before_fn.proacl
       or after_fn.prolang is distinct from before_fn.prolang
       or after_fn.proargtypes is distinct from before_fn.proargtypes
       or after_fn.prorettype is distinct from before_fn.prorettype
       or after_fn.provolatile is distinct from before_fn.provolatile
       or after_fn.proparallel is distinct from before_fn.proparallel then
      raise exception 'Stripe conflict migration: finaliser metadata changed unexpectedly';
    end if;
  end if;

  -- Supplier demand is called by the paid-payment trigger and by the finaliser.
  select * into before_fn
    from pg_proc
   where oid = 'public.club_create_supplier_demand_for_order(uuid)'::regprocedure;
  definition := pg_get_functiondef(before_fn.oid);
  patched := definition;
  if patched ~* 'on conflict\s*\(order_item_id\s*\)\s*do nothing' then
    patched := regexp_replace(
      patched,
      'on conflict\s*\(order_item_id\s*\)\s*do nothing',
      'ON CONFLICT (order_item_id) WHERE order_item_id IS NOT NULL DO NOTHING',
      'gi'
    );
  end if;
  if patched !~* 'on conflict\s*\(order_item_id\s*\)\s*where\s+order_item_id\s+is\s+not\s+null\s+do nothing' then
    raise exception 'Stripe conflict migration: expected supplier-demand conflict target was not found';
  end if;
  if patched <> definition then
    execute patched;
    select * into after_fn from pg_proc where oid = before_fn.oid;
    if after_fn.proowner is distinct from before_fn.proowner
       or after_fn.prosecdef is distinct from before_fn.prosecdef
       or after_fn.proconfig is distinct from before_fn.proconfig
       or after_fn.proacl is distinct from before_fn.proacl
       or after_fn.prolang is distinct from before_fn.prolang
       or after_fn.proargtypes is distinct from before_fn.proargtypes
       or after_fn.prorettype is distinct from before_fn.prorettype
       or after_fn.provolatile is distinct from before_fn.provolatile
       or after_fn.proparallel is distinct from before_fn.proparallel then
      raise exception 'Stripe conflict migration: supplier function metadata changed unexpectedly';
    end if;
  end if;
end;
$$;
