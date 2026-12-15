-- Register only after applying 2026-12-15-madhouse-finance-membership-cash-history.sql.
begin;

do $preflight$
declare v_name text:='supabase/migrations/2026-12-15-madhouse-finance-membership-cash-history.sql';
  v_bare text:='2026-12-15-madhouse-finance-membership-cash-history.sql';
  v_checksum text:='a6a157ac846727458c302ebc765e23cf6809fa74a94ef9e1f23f5a15ab2d40d1';
  v_definition text;
begin
  if to_regclass('public.r12_schema_migrations') is null then
    raise exception 'R12 migration ledger is missing';
  end if;
  if to_regprocedure('public.club_list_finance_membership_cash_receipts_secure(uuid,timestamptz,timestamptz,uuid,integer)') is null then
    raise exception 'Membership cash Finance history function is missing';
  end if;
  select regexp_replace(pg_get_functiondef('public.club_list_finance_membership_cash_receipts_secure(uuid,timestamptz,timestamptz,uuid,integer)'::regprocedure),'[[:space:]]+','','g') into v_definition;
  if position('club_capability_allowed(p_organisation_id,auth.uid(),''finance.view'')' in v_definition)=0
    or position('cp.state=''confirmed''andcp.reconciliation_state=''verified''' in v_definition)=0
    or position('cp.payment_received_at' in v_definition)=0
    or not has_function_privilege('authenticated','public.club_list_finance_membership_cash_receipts_secure(uuid,timestamptz,timestamptz,uuid,integer)','EXECUTE')
    or has_function_privilege('anon','public.club_list_finance_membership_cash_receipts_secure(uuid,timestamptz,timestamptz,uuid,integer)','EXECUTE')
    or has_function_privilege('public','public.club_list_finance_membership_cash_receipts_secure(uuid,timestamptz,timestamptz,uuid,integer)','EXECUTE') then
    raise exception 'Membership cash Finance history postflight failed';
  end if;
  if exists(select 1 from public.r12_schema_migrations where migration_name in (v_name,v_bare) and checksum is distinct from v_checksum) then
    raise exception 'Membership cash Finance migration ledger checksum conflict';
  end if;
end;
$preflight$;

insert into public.r12_schema_migrations(migration_name,checksum,source,note)
values ('supabase/migrations/2026-12-15-madhouse-finance-membership-cash-history.sql','a6a157ac846727458c302ebc765e23cf6809fa74a94ef9e1f23f5a15ab2d40d1',
  'manual-forward-release','Expose dated membership cash receipts and confirmed manual counter renewals in Finance history.')
on conflict(migration_name) do nothing;

do $verify$
begin
  if (select count(*) from public.r12_schema_migrations where migration_name='supabase/migrations/2026-12-15-madhouse-finance-membership-cash-history.sql' and checksum='a6a157ac846727458c302ebc765e23cf6809fa74a94ef9e1f23f5a15ab2d40d1')<>1 then
    raise exception 'Membership cash Finance migration ledger verification failed';
  end if;
end;
$verify$;

select migration_name,checksum,source,applied_at,note
from public.r12_schema_migrations
where migration_name='supabase/migrations/2026-12-15-madhouse-finance-membership-cash-history.sql';

commit;
