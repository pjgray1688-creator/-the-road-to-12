-- Make paid Apparel post-processing distinguish Apparel orders from ordinary
-- commerce orders before reading club_orders. Payment recording remains owned
-- by club_record_stripe_commerce_event; this function only finalises Apparel.
begin;

do $repair$
declare
  fn_oid oid := to_regprocedure('public.club_mark_madhouse_apparel_paid(uuid,text)');
  before_fn pg_proc%rowtype;
  after_fn pg_proc%rowtype;
  definition text;
  patched text;
  missing_count integer;
  corrected_count integer;
begin
  if fn_oid is null then
    raise exception 'Apparel payment finaliser is missing';
  end if;

  select * into before_fn from pg_proc where oid=fn_oid;
  definition := pg_get_functiondef(fn_oid);

  select count(*) into missing_count from regexp_matches(definition,
    'select\s+\*\s+into\s+d\s+from\s+public\.club_madhouse_apparel_order_details\s+where\s+order_id\s*=\s*a\.order_id\s+for\s+update\s*;\s*select\s+\*\s+into\s+o\s+from\s+public\.club_orders','gi');
  select count(*) into corrected_count from regexp_matches(definition,
    'select\s+\*\s+into\s+d\s+from\s+public\.club_madhouse_apparel_order_details\s+where\s+order_id\s*=\s*a\.order_id\s+for\s+update\s*;\s*if\s+not\s+found\s+then\s+return\s+null\s*;\s*end\s+if\s*;\s*select\s+\*\s+into\s+o\s+from\s+public\.club_orders','gi');

  if missing_count=1 and corrected_count=0 then
    patched := regexp_replace(definition,
      '(select\s+\*\s+into\s+d\s+from\s+public\.club_madhouse_apparel_order_details\s+where\s+order_id\s*=\s*a\.order_id\s+for\s+update\s*;)\s*(select\s+\*\s+into\s+o\s+from\s+public\.club_orders)',
      E'\\1\n  if not found then return null; end if;\n  \\2','i');
    execute patched;
  elsif missing_count<>0 or corrected_count<>1 then
    raise exception 'Apparel payment finaliser is not in the expected pre-repair or repaired state';
  end if;

  select * into after_fn from pg_proc where oid=fn_oid;
  definition := pg_get_functiondef(fn_oid);
  select count(*) into corrected_count from regexp_matches(definition,
    'select\s+\*\s+into\s+d\s+from\s+public\.club_madhouse_apparel_order_details\s+where\s+order_id\s*=\s*a\.order_id\s+for\s+update\s*;\s*if\s+not\s+found\s+then\s+return\s+null\s*;\s*end\s+if\s*;\s*select\s+\*\s+into\s+o\s+from\s+public\.club_orders','gi');
  if before_fn.proowner is distinct from after_fn.proowner
    or before_fn.prosecdef is distinct from after_fn.prosecdef
    or before_fn.proconfig is distinct from after_fn.proconfig
    or before_fn.proacl is distinct from after_fn.proacl
    or before_fn.prolang is distinct from after_fn.prolang
    or before_fn.provolatile is distinct from after_fn.provolatile
    or before_fn.proparallel is distinct from after_fn.proparallel
    or corrected_count<>1 then
    raise exception 'Apparel payment finaliser postcondition failed';
  end if;
end;
$repair$;

commit;
