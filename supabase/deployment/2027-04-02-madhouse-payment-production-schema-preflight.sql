-- READ ONLY. Run against Production before applying the 31 March / 1 April
-- payment migrations. Returns schema, installed safe replay-function, and
-- migration-ledger facts; it never changes data or ledger entries.
with expected_column(table_name,column_name) as (values
  ('club_memberships','id'),('club_memberships','organisation_id'),('club_memberships','status'),
  ('club_memberships','starts_at'),('club_memberships','ends_at'),('club_memberships','ended_at'),
  ('club_memberships','end_requested_at'),('club_products','price_minor'),('club_products','currency'),
  ('club_products','billing'),('club_membership_shared_contracts','responsible_payer_customer_id'),
  ('club_membership_shared_contracts','agreed_amount_minor'),('club_membership_shared_contracts','frequency'),
  ('club_membership_shared_contracts','paid_through_date'),('club_membership_shared_contracts','billing_state'),
  ('club_membership_shared_contracts','currency'),('club_membership_holders','membership_id'),
  ('club_membership_holders','customer_id'),('club_membership_holders','user_id'),
  ('club_membership_billing_arrangements','amount_minor'),
  ('club_membership_billing_arrangements','frequency'),('club_membership_billing_arrangements','collection_control'),
  ('club_membership_billing_obligations','membership_id'),('club_membership_billing_obligations','state'),
  ('club_provider_financial_transactions','provider_transaction_reference'),('club_provider_financial_transactions','event_kind'),
  ('club_manual_membership_payment_receipts','amount_minor'),('club_manual_membership_payment_receipts','payment_received_at'),
  ('club_manual_membership_payment_allocations','billing_period_start'),('club_manual_membership_payment_allocations','billing_period_end')
)
select e.table_name,e.column_name,exists(select 1 from information_schema.columns c
  where c.table_schema='public' and c.table_name=e.table_name and c.column_name=e.column_name) as present
from expected_column e order by e.table_name,e.column_name;

select exists(select 1 from information_schema.columns
  where table_schema='public' and table_name='club_memberships' and column_name='updated_at') as membership_updated_at_exists,
  to_regclass('public.r12_schema_migrations') as migration_ledger,
  to_regprocedure('public.club_next_membership_billing_due(timestamp with time zone,text)') as billing_period_helper;

select md5(p.prosrc) as installed_paid_coverage_function_prosrc_md5
from pg_proc p
where p.oid=to_regprocedure('public.club_apply_paid_membership_obligation_coverage(uuid)');

select migration_name,checksum,source,applied_at
from public.r12_schema_migrations
where migration_name in (
 'supabase/migrations/2027-03-29-production-madhouse-membership-coverage-integrity.sql',
 'supabase/migrations/2027-03-30-production-madhouse-settled-payment-coverage-replay.sql',
 'supabase/migrations/2026-12-20-madhouse-club-operations-dashboard-and-credential-view.sql',
 'supabase/migrations/2027-03-31-madhouse-legacy-payment-coverage-allocation.sql',
 'supabase/migrations/2027-04-01-madhouse-manual-membership-payment-allocations.sql'
) order by migration_name;
