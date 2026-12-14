-- Run only after applying both Finance forward migrations and reviewing their
-- postflight results. This records the two new migrations; it does not apply SQL.
begin;

do $preflight$
declare
  migration record;
  gocardless_definition text;
  stripe_definition text;
  override_definition text;
  receipt_definition text;
begin
  if to_regclass('public.r12_schema_migrations') is null then
    raise exception 'R12 migration ledger is missing';
  end if;

  for migration in
    select * from (values
      ('supabase/migrations/2026-12-15-madhouse-finance-gocardless-charge-date-repair.sql',
       '2026-12-15-madhouse-finance-gocardless-charge-date-repair.sql',
       '274e8d57e7d15b3efa29b33d567b79a65bb522ae664f2c7c1519783084284ab4'),
      ('supabase/migrations/2026-12-15-madhouse-finance-recognized-stripe-duplicates.sql',
       '2026-12-15-madhouse-finance-recognized-stripe-duplicates.sql',
       '51441322649ace3483edd043e2d07e5c0a63c49595b4b40d15438a03574307167')
    ) as required(migration_name,bare_name,checksum)
  loop
    if exists(select 1 from public.r12_schema_migrations
      where migration_name in (migration.migration_name,migration.bare_name)
        and checksum is distinct from migration.checksum) then
      raise exception 'Migration ledger checksum conflict for %',migration.migration_name;
    end if;
  end loop;

  if to_regprocedure('public.club_list_gocardless_finance_transactions(uuid,timestamptz,timestamptz,integer)') is null then
    raise exception 'GoCardless Finance RPC is missing';
  end if;
  select pg_get_functiondef('public.club_list_gocardless_finance_transactions(uuid,timestamptz,timestamptz,integer)'::regprocedure)
    into gocardless_definition;
  if position('coalesce(t.provider_status_updated_at,t.charge_date::timestamp at time zone ''Europe/London'')' in gocardless_definition)=0
     or position('when t.provider_status in (''refunded'',''partially_refunded'',''charged_back'') then t.provider_status_updated_at' in gocardless_definition)=0
     or not has_function_privilege('authenticated','public.club_list_gocardless_finance_transactions(uuid,timestamptz,timestamptz,integer)','EXECUTE')
     or has_function_privilege('anon','public.club_list_gocardless_finance_transactions(uuid,timestamptz,timestamptz,integer)','EXECUTE') then
    raise exception 'GoCardless Finance postflight failed; ledger rows were not registered';
  end if;

  if to_regprocedure('public.club_list_stripe_finance_transactions(uuid,timestamptz,timestamptz,integer)') is null
     or to_regprocedure('public.club_set_provider_finance_classification_override(uuid,uuid,text,text)') is null
     or to_regprocedure('public.club_provider_financial_event_has_r12_receipt(uuid,uuid)') is null then
    raise exception 'Recognized Stripe duplicate Finance functions are missing';
  end if;
  select pg_get_functiondef('public.club_list_stripe_finance_transactions(uuid,timestamptz,timestamptz,integer)'::regprocedure)
    into stripe_definition;
  select pg_get_functiondef('public.club_set_provider_finance_classification_override(uuid,uuid,text,text)'::regprocedure)
    into override_definition;
  select pg_get_functiondef('public.club_provider_financial_event_has_r12_receipt(uuid,uuid)'::regprocedure)
    into receipt_definition;
  if position('club_provider_financial_event_has_r12_receipt(e.organisation_id,e.id)' in stripe_definition)=0
     or position('commerce_unmatched' in stripe_definition)=0
     or position('club_provider_financial_event_has_r12_receipt(organisation_id,id)' in override_definition)=0
     or position('club_payments' in receipt_definition)=0
     or not has_function_privilege('authenticated','public.club_list_stripe_finance_transactions(uuid,timestamptz,timestamptz,integer)','EXECUTE')
     or has_function_privilege('anon','public.club_list_stripe_finance_transactions(uuid,timestamptz,timestamptz,integer)','EXECUTE')
     or not has_function_privilege('authenticated','public.club_set_provider_finance_classification_override(uuid,uuid,text,text)','EXECUTE')
     or has_function_privilege('anon','public.club_set_provider_finance_classification_override(uuid,uuid,text,text)','EXECUTE') then
    raise exception 'Stripe Finance postflight failed; ledger rows were not registered';
  end if;
end;
$preflight$;

insert into public.r12_schema_migrations(migration_name,checksum,source,note)
values
 ('supabase/migrations/2026-12-15-madhouse-finance-gocardless-charge-date-repair.sql',
  '274e8d57e7d15b3efa29b33d567b79a65bb522ae664f2c7c1519783084284ab4',
  'manual-forward-release','Restore verified scheduled charge-date reporting for successful historical GoCardless membership receipts.'),
 ('supabase/migrations/2026-12-15-madhouse-finance-recognized-stripe-duplicates.sql',
  '51441322649ace3483edd043e2d07e5c0a63c49595b4b40d15438a03574307167',
  'manual-forward-release','Require recognized R12 receipt evidence before excluding Stripe provider events as duplicates.')
on conflict(migration_name) do nothing;

do $verify$
begin
  if (select count(*) from public.r12_schema_migrations where
    (migration_name='supabase/migrations/2026-12-15-madhouse-finance-gocardless-charge-date-repair.sql'
      and checksum='274e8d57e7d15b3efa29b33d567b79a65bb522ae664f2c7c1519783084284ab4')
    or (migration_name='supabase/migrations/2026-12-15-madhouse-finance-recognized-stripe-duplicates.sql'
      and checksum='51441322649ace3483edd043e2d07e5c0a63c49595b4b40d15438a03574307167'))<>2 then
    raise exception 'Finance migration ledger registration verification failed';
  end if;
end;
$verify$;

select migration_name,checksum,source,applied_at,note
from public.r12_schema_migrations
where migration_name in (
  'supabase/migrations/2026-12-15-madhouse-finance-gocardless-charge-date-repair.sql',
  'supabase/migrations/2026-12-15-madhouse-finance-recognized-stripe-duplicates.sql'
)
order by migration_name;

commit;
