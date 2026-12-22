-- Run only after the read-only reconciliation migration succeeds. This records
-- a distinct verification action. It does not register the mismatched 30 March
-- migration as if its published checksum matched the installed Production code.
begin;
do $register$
declare
  n constant text := 'supabase/migrations/2027-04-02-madhouse-settled-payment-coverage-production-reconciliation.sql';
  h constant text := '0f209a75fde5e5dab37a0fe1f4244672a964c4c24a87126a4a16e885478ebbc1';
  existing text;
begin
  if md5((select p.prosrc from pg_proc p where p.oid=to_regprocedure('public.club_apply_paid_membership_obligation_coverage(uuid)')))
      is distinct from '1349b9bfdce3e61842d25c0df72156b4' then
    raise exception 'Installed paid-coverage function is not the reviewed Production implementation';
  end if;
  if exists(select 1 from public.r12_schema_migrations
      where migration_name='supabase/migrations/2027-03-30-production-madhouse-settled-payment-coverage-replay.sql') then
    raise exception 'The 30 March migration ledger row exists; inspect its checksum and source manually';
  end if;
  select checksum into existing from public.r12_schema_migrations where migration_name=n;
  if existing is not null and existing<>h then raise exception 'Forward reconciliation ledger checksum conflict'; end if;
  insert into public.r12_schema_migrations(migration_name,checksum,source,note)
  values(n,h,'manual-forward-release','Read-only verification of the reviewed Production settled-payment helper; 2027-03-30 migration was not replayed and is not represented as checksum-matched')
  on conflict(migration_name) do nothing;
end;
$register$;
commit;

select migration_name,checksum,source,applied_at,note from public.r12_schema_migrations
where migration_name='supabase/migrations/2027-04-02-madhouse-settled-payment-coverage-production-reconciliation.sql';
