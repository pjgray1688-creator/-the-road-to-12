-- Accept Stripe's documented live/test Checkout Session ID formats in the
-- authenticated class-booking attachment RPC. No booking, payment or access
-- state is changed by this migration.
do $migration$
declare
  function_id oid := to_regprocedure('public.club_attach_class_stripe_checkout(uuid,text,text)');
  before_function pg_proc%rowtype;
  after_function pg_proc%rowtype;
  definition text;
  patched text;
begin
  if function_id is null then
    raise exception 'Required class checkout attachment RPC is missing';
  end if;

  select * into before_function from pg_proc where oid=function_id;
  definition := pg_get_functiondef(function_id);

  if position('^cs_(test|live)_[A-Za-z0-9]+$' in definition) > 0
     and position('^cs_[A-Za-z0-9]+$' in definition) = 0 then
    return;
  end if;
  if position('^cs_[A-Za-z0-9]+$' in definition) = 0 then
    raise exception 'Class checkout attachment validation differs from the expected preflight';
  end if;

  patched := replace(
    definition,
    'p_checkout_id !~ ''^cs_[A-Za-z0-9]+$''',
    'p_checkout_id !~ ''^cs_(test|live)_[A-Za-z0-9]+$'''
  );
  if patched = definition
     or position('^cs_(test|live)_[A-Za-z0-9]+$' in patched) = 0
     or position('^cs_[A-Za-z0-9]+$' in patched) > 0 then
    raise exception 'Class checkout attachment validator could not be patched safely';
  end if;

  execute patched;

  select * into after_function from pg_proc where oid=function_id;
  if after_function.proowner is distinct from before_function.proowner
     or after_function.prosecdef is distinct from before_function.prosecdef
     or after_function.proconfig is distinct from before_function.proconfig
     or after_function.proacl is distinct from before_function.proacl
     or after_function.proargtypes is distinct from before_function.proargtypes
     or after_function.prorettype is distinct from before_function.prorettype
     or after_function.prolang is distinct from before_function.prolang
     or after_function.provolatile is distinct from before_function.provolatile
     or after_function.proparallel is distinct from before_function.proparallel then
    raise exception 'Class checkout RPC metadata changed unexpectedly';
  end if;
  definition := pg_get_functiondef(function_id);
  if position('^cs_(test|live)_[A-Za-z0-9]+$' in definition) = 0
     or position('^cs_[A-Za-z0-9]+$' in definition) > 0 then
    raise exception 'Class checkout session ID validator postflight failed';
  end if;
end;
$migration$;
