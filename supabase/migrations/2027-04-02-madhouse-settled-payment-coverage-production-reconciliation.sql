-- Production already contains the guarded settled-payment coverage helper in
-- a modified form. Verify that exact function body and leave it untouched.
-- This forward reconciliation deliberately does not replay the 2027-03-30
-- migration or claim its published checksum describes the installed function.
begin;
do $reconcile$
declare
  installed_prosrc_md5 text;
begin
  select md5(p.prosrc) into installed_prosrc_md5
    from pg_proc p
   where p.oid='public.club_apply_paid_membership_obligation_coverage(uuid)'::regprocedure;
  if installed_prosrc_md5 is distinct from '1349b9bfdce3e61842d25c0df72156b4' then
    raise exception 'Installed paid-coverage function is not the reviewed Production implementation; stop for review';
  end if;
  if exists(select 1 from public.r12_schema_migrations
      where migration_name='supabase/migrations/2027-03-30-production-madhouse-settled-payment-coverage-replay.sql') then
    raise exception 'The 2027-03-30 migration name is already present; verify its ledger entry manually';
  end if;
end;
$reconcile$;
commit;
