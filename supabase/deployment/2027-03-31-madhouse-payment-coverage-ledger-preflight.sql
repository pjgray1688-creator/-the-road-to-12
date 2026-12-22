-- Read-only ledger and installation comparison for the legacy coverage release.
-- Run against Production before applying anything. No data is changed.
with expected(migration_name,checksum,sequence,expected_state) as (
  values
    ('supabase/migrations/2027-03-29-production-madhouse-membership-coverage-integrity.sql',
     'f5f9a4cca57eb102acd42e6029c754c4c08228ff0ef3c3bea297f33aa4d5afbd',1,'APPLIED_CONFIRMED'),
    ('supabase/migrations/2027-03-30-production-madhouse-settled-payment-coverage-replay.sql',
     'e3b4341fd84c4e129d5920303a121825b0548d57c8fa3024b0a3b1e772d5f97a',2,'DO_NOT_REPLAY_MODIFIED_PRODUCTION_FUNCTION'),
    ('supabase/migrations/2026-12-20-madhouse-club-operations-dashboard-and-credential-view.sql',
     'eb38796c527f738e65172904eb425424f7c764d13865f5f2fa6573ab93202e7b',3,'VERIFY_BEFORE_APPLY'),
    ('supabase/migrations/2027-03-31-madhouse-legacy-payment-coverage-allocation.sql',
     '8229b6fb3f90b14ed286844ec2656b28fe454c56133747bb653a3cfd13419f39',4,'NOT_APPLIED_YET'),
    ('supabase/migrations/2027-04-01-madhouse-manual-membership-payment-allocations.sql',
     'df63322840bb8df42bd00734d899c6943931938da1e0591e922e7a5eda77c103',5,'NOT_APPLIED_YET'),
    ('supabase/migrations/2027-04-02-madhouse-settled-payment-coverage-production-reconciliation.sql',
     '0f209a75fde5e5dab37a0fe1f4244672a964c4c24a87126a4a16e885478ebbc1',6,'VERIFY_INSTALLED_IMPLEMENTATION_ONLY')
), ledger as (
  select migration_name,checksum,source,applied_at
  from public.r12_schema_migrations
  where migration_name in (select migration_name from expected)
)
select e.sequence,e.migration_name,e.expected_state,e.checksum expected_checksum,
       l.checksum registered_checksum,l.source,l.applied_at,
       case when l.migration_name is null then 'NOT_REGISTERED'
            when l.checksum<>e.checksum then 'CHECKSUM_MISMATCH_STOP'
            else 'LEDGER_VERIFIED' end as ledger_result
from expected e left join ledger l using(migration_name)
order by e.sequence;

select
  to_regprocedure('public.club_apply_paid_membership_obligation_coverage(uuid)') is not null as obligation_coverage_function,
  exists(select 1 from pg_trigger where tgrelid='public.club_membership_billing_obligations'::regclass
    and tgname='club_apply_paid_membership_obligation_coverage' and not tgisinternal and tgenabled<>'D') as obligation_coverage_trigger,
  exists(select 1 from pg_trigger where tgrelid='public.club_membership_billing_payments'::regclass
    and tgname='club_apply_paid_membership_payment_coverage' and not tgisinternal and tgenabled<>'D') as payment_coverage_trigger,
  to_regclass('public.club_membership_coverage_reconciliation_events') is not null as settled_replay_audit_table,
  to_regclass('public.club_membership_legacy_payment_allocations') is not null as legacy_allocation_table,
  to_regclass('public.club_membership_legacy_payment_coverage_review') is not null as legacy_review_queue,
  to_regclass('public.club_membership_legacy_payment_coverage_audit') is not null as legacy_coverage_audit,
  to_regprocedure('public.club_reconcile_gocardless_legacy_membership_webhook(text)') is not null as legacy_gocardless_webhook_reconciler;
