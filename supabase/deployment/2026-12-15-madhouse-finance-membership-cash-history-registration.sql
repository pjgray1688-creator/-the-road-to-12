-- Register only after the cash-history migration has completed its postflight.
begin;

do $preflight$
declare
  v_name text:='supabase/migrations/2026-12-15-madhouse-finance-membership-cash-history.sql';
  v_bare text:='2026-12-15-madhouse-finance-membership-cash-history.sql';
  v_checksum text:='ffb3facbaf516e9d186c866967a044b9edba58e6bf49a395165d472a0e17befe';
  v_signature text:='public.club_list_finance_membership_cash_receipts_secure(uuid,timestamptz,timestamptz,uuid,integer)';
  v_definition text;
begin
  if to_regclass('public.r12_schema_migrations') is null then
    raise exception 'Required migration-ledger relation public.r12_schema_migrations is missing' using errcode='42P01';
  end if;
  if to_regprocedure(v_signature) is null then
    raise exception 'Required registration function % is missing',v_signature using errcode='42883';
  end if;
  if to_regprocedure('public.club_capability_allowed(uuid,uuid,text)') is null then
    raise exception 'Required authorization function public.club_capability_allowed(uuid,uuid,text) is missing' using errcode='42883';
  end if;
  if to_regprocedure('public.club_location_authorized(uuid,uuid)') is null then
    raise exception 'Required authorization function public.club_location_authorized(uuid,uuid) is missing' using errcode='42883';
  end if;
  if to_regprocedure('public.club_has_active_role(uuid,text[])') is null then
    raise exception 'Required authorization function public.club_has_active_role(uuid,text[]) is missing' using errcode='42883';
  end if;

  select regexp_replace(pg_get_functiondef(v_signature::regprocedure),'[[:space:]]+','','g') into v_definition;
  if position('club_capability_allowed(p_organisation_id,auth.uid(),''finance.view'')' in v_definition)=0 then
    raise exception 'Finance cash-history function is missing its organisation Finance capability check';
  end if;
  if position('o.payment_method_family=''cash''' in v_definition)=0
    or position('o.statein(''paid'',''recovered'')' in v_definition)=0
    or position('bp.provider_referencelike''staff-cash:%''' in v_definition)=0
    or position('bp.occurred_atasfinance_date' in v_definition)=0 then
    raise exception 'Finance cash-history function does not use the installed cash settlement evidence';
  end if;
  if not has_function_privilege('authenticated',v_signature,'EXECUTE') then
    raise exception 'authenticated is missing EXECUTE on %',v_signature;
  end if;
  if has_function_privilege('anon',v_signature,'EXECUTE') then
    raise exception 'anon unexpectedly has EXECUTE on %',v_signature;
  end if;
  if exists (
    select 1 from pg_proc p,
      lateral aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
    where p.oid=to_regprocedure(v_signature) and a.grantee=0 and a.privilege_type='EXECUTE'
  ) then
    raise exception 'PUBLIC unexpectedly has EXECUTE on %',v_signature;
  end if;
  if has_function_privilege('service_role',v_signature,'EXECUTE') then
    raise exception 'service_role unexpectedly has EXECUTE on %',v_signature;
  end if;
  if exists(select 1 from public.r12_schema_migrations
      where migration_name in (v_name,v_bare) and checksum is distinct from v_checksum) then
    raise exception 'Cash-history migration ledger checksum conflict for %',v_name;
  end if;
end;
$preflight$;

insert into public.r12_schema_migrations(migration_name,checksum,source,note)
values (
  'supabase/migrations/2026-12-15-madhouse-finance-membership-cash-history.sql',
  'ffb3facbaf516e9d186c866967a044b9edba58e6bf49a395165d472a0e17befe',
  'manual-forward-release',
  'Expose only cash-settled membership billing payments recorded by the installed staff-cash settlement function.'
)
on conflict(migration_name) do nothing;

do $verify$
begin
  if (select count(*) from public.r12_schema_migrations
      where migration_name='supabase/migrations/2026-12-15-madhouse-finance-membership-cash-history.sql'
        and checksum='ffb3facbaf516e9d186c866967a044b9edba58e6bf49a395165d472a0e17befe')<>1 then
    raise exception 'Cash-history full-path migration ledger verification failed';
  end if;
end;
$verify$;

select migration_name,checksum,source,applied_at,note
from public.r12_schema_migrations
where migration_name='supabase/migrations/2026-12-15-madhouse-finance-membership-cash-history.sql';

commit;
