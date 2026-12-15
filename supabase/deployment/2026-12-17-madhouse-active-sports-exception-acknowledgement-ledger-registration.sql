-- Run only after applying the acknowledgement migration and its postflight.
-- This records an already-applied migration; it does not apply schema changes.
begin;

do $preflight$
declare existing text;
begin
  if to_regclass('public.r12_schema_migrations') is null then
    raise exception 'R12 migration ledger is missing';
  end if;
  if to_regprocedure('public.club_acknowledge_active_sports_stock_action(uuid,text)') is null
     or to_regprocedure('public.club_list_active_sports_stock_actions(uuid,boolean)') is null
     or not exists (
       select 1 from information_schema.columns
       where table_schema='public' and table_name='club_active_sports_stock_actions'
         and column_name='acknowledged_at'
     )
     or not exists (
       select 1 from information_schema.columns
       where table_schema='public' and table_name='club_active_sports_stock_actions'
         and column_name='acknowledged_by'
     ) then
    raise exception 'Acknowledgement postflight is incomplete; apply migration and postflight first';
  end if;
  if not has_function_privilege('authenticated','public.club_acknowledge_active_sports_stock_action(uuid,text)','EXECUTE')
     or has_function_privilege('anon','public.club_acknowledge_active_sports_stock_action(uuid,text)','EXECUTE') then
    raise exception 'Acknowledgement RPC grants do not match the postflight contract';
  end if;
  select checksum into existing from public.r12_schema_migrations
    where migration_name='supabase/migrations/2026-12-17-madhouse-active-sports-exception-acknowledgement.sql';
  if existing is not null and existing<>'28f787941f5d1bc091092fe64d1e9cba90e905a12a7464183e2408b769019595' then
    raise exception 'Acknowledgement migration ledger checksum conflict: %', existing;
  end if;
end;
$preflight$;

insert into public.r12_schema_migrations(migration_name,checksum,source,note)
values (
  'supabase/migrations/2026-12-17-madhouse-active-sports-exception-acknowledgement.sql',
  '28f787941f5d1bc091092fe64d1e9cba90e905a12a7464183e2408b769019595',
  'manual-supabase-sql-editor',
  'Auditable staff acknowledgement for open Active Sports supplier stock exceptions.'
)
on conflict (migration_name) do nothing;

do $postflight$
begin
  if not exists (
    select 1 from public.r12_schema_migrations
    where migration_name='supabase/migrations/2026-12-17-madhouse-active-sports-exception-acknowledgement.sql'
      and checksum='28f787941f5d1bc091092fe64d1e9cba90e905a12a7464183e2408b769019595'
  ) then
    raise exception 'Acknowledgement migration ledger registration failed';
  end if;
end;
$postflight$;

select migration_name,checksum,source,applied_at,note
from public.r12_schema_migrations
where migration_name='supabase/migrations/2026-12-17-madhouse-active-sports-exception-acknowledgement.sql';
commit;
