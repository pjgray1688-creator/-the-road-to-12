-- Run only after applying the linked forward migration and reviewing its
-- embedded postflight. This records a matching migration checksum only.
begin;
do $register_membership_coverage$
declare
  v_name constant text:='supabase/migrations/2027-03-29-production-madhouse-membership-coverage-integrity.sql';
  v_checksum constant text:='06ef965ce4633d986474b86532b393a204e0d87f35429f234ee196a6d6ae3918';
  v_existing text;
begin
  if to_regclass('public.r12_schema_migrations') is null
     or position('R12_EXPLICIT_LEGACY_EXPIRY_UPDATE_V1' in pg_get_functiondef('public.club_set_fixed_term_membership_boundary()'::regprocedure))=0
     or to_regprocedure('public.club_apply_paid_membership_obligation_coverage(uuid)') is null
     or not exists(select 1 from pg_trigger where tgrelid='public.club_membership_billing_obligations'::regclass and tgname='club_apply_paid_membership_obligation_coverage' and not tgisinternal and tgenabled<>'D')
     or not exists(select 1 from pg_trigger where tgrelid='public.club_membership_billing_payments'::regclass and tgname='club_apply_paid_membership_payment_coverage' and not tgisinternal and tgenabled<>'D')
     or not exists(select 1 from pg_trigger where tgrelid='public.club_stripe_membership_events'::regclass and tgname='club_reconcile_stripe_membership_period_reversal' and not tgisinternal and tgenabled<>'D') then
    raise exception 'Membership coverage migration postflight failed; no marker was registered';
  end if;
  select checksum into v_existing from public.r12_schema_migrations where migration_name=v_name;
  if v_existing is not null and v_existing<>v_checksum then
    raise exception 'Membership coverage migration checksum mismatch';
  end if;
  insert into public.r12_schema_migrations(migration_name,checksum,source,note)
    values(v_name,v_checksum,'manual-forward-release','Replay-safe settled provider payments advance recurring membership coverage')
    on conflict(migration_name) do nothing;
end;
$register_membership_coverage$;
commit;

select migration_name,checksum,source,applied_at
from public.r12_schema_migrations
where migration_name='supabase/migrations/2027-03-29-production-madhouse-membership-coverage-integrity.sql';
