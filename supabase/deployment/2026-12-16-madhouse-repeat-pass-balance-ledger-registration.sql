-- Run only after applying the matching forward migration successfully.
begin;
set local lock_timeout='5s';
set local statement_timeout='30s';
do $preflight$
declare
  v_name constant text:='supabase/migrations/2026-12-16-madhouse-repeat-passes-and-card-balance.sql';
  v_sha constant text:='7ed875cbf0da2369d7ebffd4ad760872721f3cd8c3a265f0ba0c042135e045f8';
  v_existing text;
begin
  if to_regclass('public.r12_schema_migrations') is null then raise exception 'R12 migration ledger is unavailable'; end if;
  if to_regclass('public.club_balance_card_topup_attempts') is null
    or to_regclass('public.club_balance_card_topup_events') is null
    or to_regprocedure('public.club_prepare_madhouse_repeat_pass(uuid,uuid,text)') is null
    or to_regprocedure('public.club_list_my_madhouse_repeat_pass_options(uuid)') is null
    or to_regprocedure('public.club_get_my_madhouse_health_screening_status(uuid)') is null
    or to_regprocedure('public.club_begin_madhouse_balance_card_topup(uuid,uuid,integer,text)') is null
    or to_regprocedure('public.club_record_madhouse_balance_card_topup_event(uuid,text,text,text,text,text,integer,integer,text)') is null
    or to_regprocedure('public.club_begin_staff_stripe_commerce_split_attempt(uuid,uuid,uuid,jsonb,integer,text)') is null then
    raise exception 'Madhouse repeat pass and Balance migration effects are not fully installed';
  end if;
  select checksum into v_existing from public.r12_schema_migrations where migration_name=v_name;
  if found and v_existing is distinct from v_sha then raise exception 'Migration ledger name already has a different checksum'; end if;
end;
$preflight$;
insert into public.r12_schema_migrations(migration_name,checksum,source,note)
values('supabase/migrations/2026-12-16-madhouse-repeat-passes-and-card-balance.sql',
 '7ed875cbf0da2369d7ebffd4ad760872721f3cd8c3a265f0ba0c042135e045f8',
 'manual-sql-editor','Repeat Madhouse Day/Week passes, annual private screening renewal, signed card Balance top-ups, and staff card split checkout')
on conflict(migration_name) do nothing;
do $postflight$
begin
  if not exists(select 1 from public.r12_schema_migrations where migration_name='supabase/migrations/2026-12-16-madhouse-repeat-passes-and-card-balance.sql' and checksum='7ed875cbf0da2369d7ebffd4ad760872721f3cd8c3a265f0ba0c042135e045f8') then
    raise exception 'Madhouse repeat pass and Balance migration ledger registration failed';
  end if;
end;
$postflight$;
commit;
