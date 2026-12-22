-- Run only after the forward trigger reconciliation succeeds. This records a
-- distinct action; it does not register the mismatched 30 March migration.
begin;
do $register$
declare
  n constant text := 'supabase/migrations/2027-04-02-madhouse-settled-payment-coverage-production-reconciliation.sql';
  h constant text := 'd5a37b8ad706ebff2e0fa7a5aa2a52c412647f6b12d2d5ba7c110f9ecaa2af8c';
  existing text;
begin
  if md5((select p.prosrc from pg_proc p where p.oid=to_regprocedure('public.club_apply_paid_membership_obligation_coverage(uuid)')))
      is distinct from '1349b9bfdce3e61842d25c0df72156b4' then
    raise exception 'Installed paid-coverage function is not the reviewed Production implementation';
  end if;
  if coalesce(position('row_json' in (select p.prosrc from pg_proc p where p.oid=to_regprocedure('public.club_apply_paid_membership_obligation_coverage_trigger()'))),0) = 0 then
    raise exception 'Payment coverage trigger row-shape fix is missing';
  end if;
  if coalesce(position('payment_method_family=''cash''' in (select p.prosrc from pg_proc p where p.oid=to_regprocedure('public.club_establish_membership_anniversary()'))),0) = 0 then
    raise exception 'Cash receipt billing-anchor preservation is missing';
  end if;
  if coalesce(position('new.payment_method_family<>''cash''' in (select p.prosrc from pg_proc p where p.oid=to_regprocedure('public.club_initialise_membership_anniversary()'))),0) = 0 then
    raise exception 'Cash initialisation changed the explicit billing anchor';
  end if;
  if exists(select 1 from public.r12_schema_migrations
      where migration_name='supabase/migrations/2027-03-30-production-madhouse-settled-payment-coverage-replay.sql') then
    raise exception 'The 30 March migration ledger row exists; inspect its checksum and source manually';
  end if;
  select checksum into existing from public.r12_schema_migrations where migration_name=n;
  if existing is not null and existing<>h then raise exception 'Forward reconciliation ledger checksum conflict'; end if;
  insert into public.r12_schema_migrations(migration_name,checksum,source,note)
  values(n,h,'manual-forward-release','Verified the retained Production coverage helper and fixed the shared payment/obligation trigger row-shape handling; 2027-03-30 migration was not replayed or registered')
  on conflict(migration_name) do nothing;
end;
$register$;
commit;

select migration_name,checksum,source,applied_at,note from public.r12_schema_migrations
where migration_name='supabase/migrations/2027-04-02-madhouse-settled-payment-coverage-production-reconciliation.sql';
