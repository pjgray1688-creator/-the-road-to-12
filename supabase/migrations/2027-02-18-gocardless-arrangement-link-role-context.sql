-- The existing arrangement-link RPC is invoked only by the authenticated
-- server action through the service-role client. auth.uid() is therefore NULL
-- inside that RPC. Keep the service-role gate and independently verify the
-- supplied actor's active owner/gym_admin role; do not require a user JWT in
-- the service-role database context.
do $$
declare
  function_oid oid := to_regprocedure('public.club_link_verified_gocardless_arrangement(uuid,uuid,uuid,text,text,text,text,text)');
  before_fn pg_proc%rowtype;
  after_fn pg_proc%rowtype;
  definition text;
  patched text;
begin
  if function_oid is null then
    raise exception 'Apply the verified GoCardless arrangement-linking migration before this correction';
  end if;

  select * into before_fn from pg_proc where oid=function_oid;
  definition := pg_get_functiondef(function_oid);
  if definition ~* 'if\s+auth\.uid\(\)\s+is\s+null\s+or\s+actor_role\s+is\s+null\s+then' then
    patched := regexp_replace(
      definition,
      'if\s+auth\.uid\(\)\s+is\s+null\s+or\s+actor_role\s+is\s+null\s+then',
      'IF actor_role IS NULL THEN',
      'i'
    );
  elsif definition ~* 'if\s+actor_role\s+is\s+null\s+then'
    and definition ~* 'auth\.role\(\)\s*<>\s*''service_role''' then
    patched := definition;
  else
    raise exception 'GoCardless arrangement-link authorization contract differs; refusing to patch';
  end if;

  if patched !~* 'auth\.role\(\)\s*<>\s*''service_role'''
    or patched !~* 'select\s+role\s+into\s+actor_role[\s\S]*club_members[\s\S]*active'
    or patched ~* 'if\s+auth\.uid\(\)\s+is\s+null\s+or\s+actor_role\s+is\s+null\s+then' then
    raise exception 'GoCardless arrangement-link authorization checks failed preflight';
  end if;

  if patched <> definition then
    execute patched;
  end if;

  select * into after_fn from pg_proc where oid=function_oid;
  if after_fn.proowner is distinct from before_fn.proowner
    or after_fn.prosecdef is distinct from before_fn.prosecdef
    or after_fn.proconfig is distinct from before_fn.proconfig
    or after_fn.proacl is distinct from before_fn.proacl
    or after_fn.prolang is distinct from before_fn.prolang
    or after_fn.proargtypes is distinct from before_fn.proargtypes
    or after_fn.prorettype is distinct from before_fn.prorettype
    or after_fn.provolatile is distinct from before_fn.provolatile
    or after_fn.proparallel is distinct from before_fn.proparallel then
    raise exception 'GoCardless arrangement-link function metadata changed unexpectedly';
  end if;
end;
$$;
