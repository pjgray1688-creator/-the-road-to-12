-- Read only. Confirm the 30 March replay was not registered, the retained
-- Production helper is unchanged, and the trigger handles each row shape.
select md5(p.prosrc) as installed_function_md5,
       md5(p.prosrc)='1349b9bfdce3e61842d25c0df72156b4' as reviewed_production_function
from pg_proc p
where p.oid=to_regprocedure('public.club_apply_paid_membership_obligation_coverage(uuid)');

select p.oid::regprocedure as trigger_function,
       position('row_json' in p.prosrc)>0 as row_shape_guard_present,
       position('provider_type' in p.prosrc)>0 as obligation_reversal_guard_present
from pg_proc p
where p.oid=to_regprocedure('public.club_apply_paid_membership_obligation_coverage_trigger()');

select p.oid::regprocedure as anniversary_function,
       position('payment_method_family=''cash''' in p.prosrc)>0 as cash_billing_anchor_preserved
from pg_proc p
where p.oid=to_regprocedure('public.club_establish_membership_anniversary()');

select p.oid::regprocedure as anniversary_initialiser,
       position('new.payment_method_family<>''cash''' in p.prosrc)>0 as cash_initialisation_preserves_explicit_anchor
from pg_proc p
where p.oid=to_regprocedure('public.club_initialise_membership_anniversary()');

select migration_name,checksum,source,applied_at,note
from public.r12_schema_migrations
where migration_name in (
  'supabase/migrations/2027-03-30-production-madhouse-settled-payment-coverage-replay.sql',
  'supabase/migrations/2027-04-02-madhouse-settled-payment-coverage-production-reconciliation.sql'
)
order by migration_name;
