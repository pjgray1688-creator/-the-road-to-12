-- Independent, read-only postflight for coordinated Madhouse release acceptance.
-- Do not run ledger registration until every expected result is reviewed.

with expected(migration_name,expected_sha256) as (values
 ('supabase/migrations/2026-12-02-club-customer-orders-workflow.sql','4bea8a9e9bf832534bd9a2b3952ad858e578294748c971c3bad6735ec3454a89'),
 ('supabase/migrations/2026-12-02-gocardless-financial-import-read-grants.sql','9eb233559cad73772c93829c100a8525d3657236dbb5729e0b1f87ca33895141'),
 ('supabase/migrations/2026-12-11-club-pos-line-refunds.sql','5bdcf405392811c4ab53fc8f60bd1bbe1a5c90a89950a3054abb8529cbb72aac'),
 ('supabase/migrations/2026-11-13-club-finance-revenue-breakdowns.sql','c33e0a275e5d539a9fc27f9d75c34c42cefa83b26ea9eba92a50137dbb39722a'),
 ('supabase/migrations/2026-11-13-club-glow-finance-report-rpc.sql','201736f84475b9f57d330033f728224fb75ececbbac6dc1654aaba75477a3d93'),
 ('supabase/migrations/2026-11-13-club-finance-member-counts-rpc.sql','40de399f0b96be10aaa479ae8627a39dec15c29033405a0fefc9a96589c45a81'),
 ('supabase/migrations/2027-03-03-stripe-provider-financial-history.sql','c3f91aa27203e075c7c65472faacb1b7cbdcadbf53bf597e2625aac000bd2139'),
 ('supabase/migrations/2027-03-04-stripe-financial-history-deduplication-safety.sql','31bfc710e04a734073bbd4fab9be28d8a00d1b84394796bb97a946371c74e3b7'),
 ('supabase/migrations/2027-03-05-provider-customer-identity-duplicates.sql','f31e286c99d9ae4d419545514345088e480559bd681766c3fee3e391de5186e7'),
 ('supabase/migrations/2027-03-03-madhouse-finance-reporting-rpcs.sql','dbfd5fe9103f5acd629379aa3e16fe8b70ad7890b6643bcd027a65e0d140fd23'),
 ('supabase/migrations/2026-12-04-madhouse-recurring-schedule-handover.sql','7aee08ae572e02ca0cd7b4af6aa3028692d171f75d6d2728e2a075afed8b354b'),
 ('supabase/migrations/2026-12-05-madhouse-collection-submission-safety.sql','2cbd0913708935eae39c04252451c223784f2119201760cb5f406cd47c706fb7')
)
select e.migration_name,e.expected_sha256,l.checksum as recorded_sha256,l.source,l.applied_at,
       l.migration_name is not null as ledger_present,
       l.checksum=e.expected_sha256 as checksum_matches
from expected e left join public.r12_schema_migrations l using(migration_name)
order by e.migration_name;

select to_regprocedure('public.club_management_list_orders_secure(uuid,text,text,uuid,integer)') is not null as customer_orders_rpc,
       to_regprocedure('public.club_list_gocardless_finance_transactions(uuid,timestamptz,timestamptz,integer)') is not null as gocardless_finance_rpc,
       to_regprocedure('public.club_list_finance_commerce_category_report_secure(uuid,timestamptz,timestamptz,uuid)') is not null as category_report_rpc,
       to_regprocedure('public.club_list_glow_finance_report(uuid,timestamptz,timestamptz,uuid)') is not null as glow_finance_rpc,
       to_regprocedure('public.club_finance_member_counts_secure(uuid)') is not null as member_count_rpc,
       to_regprocedure('public.club_list_stripe_finance_transactions(uuid,timestamptz,timestamptz,integer)') is not null as stripe_finance_rpc;

select to_regclass('public.club_membership_schedule_imports') is not null as schedule_staging,
       to_regclass('public.club_membership_schedule_import_rows') is not null as schedule_staging_rows,
       to_regclass('public.club_membership_collection_handovers') is not null as collection_handover_evidence,
       to_regprocedure('public.club_authorize_gocardless_collection_submission(uuid,text)') is not null as pre_submit_authorization_rpc,
       has_function_privilege('service_role','public.club_authorize_gocardless_collection_submission(uuid,text)','EXECUTE') as worker_authorized,
       not has_function_privilege('authenticated','public.club_authorize_gocardless_collection_submission(uuid,text)','EXECUTE') as authenticated_cannot_submit,
       not has_function_privilege('anon','public.club_authorize_gocardless_collection_submission(uuid,text)','EXECUTE') as anonymous_cannot_submit;

with functions as (
  select pg_get_functiondef(to_regprocedure('public.club_claim_due_gocardless_collections(integer,text,integer)')) as claim_definition,
         pg_get_functiondef(to_regprocedure('public.club_authorize_gocardless_collection_submission(uuid,text)')) as authorize_definition,
         pg_get_functiondef(to_regprocedure('public.club_suspend_membership_collections(uuid,text)')) as suspend_definition
)
select position('collection_control' in claim_definition)>0 as claim_checks_collection_owner,
       position('emergency_suspended_at' in claim_definition)>0 as claim_checks_emergency_suspension,
       position('collection_control' in authorize_definition)>0 as submission_rechecks_collection_owner,
       position('emergency_suspended_at' in authorize_definition)>0 as submission_rechecks_emergency_suspension,
       position('provider_payment_reference is null' in suspend_definition)>0 as suspension_releases_only_unsubmitted_claims,
       position('collection_claimed_by=null' in suspend_definition)>0 as suspension_clears_claim_owner
from functions;

select p.oid::regprocedure as signature,p.prosecdef as security_definer,p.proconfig as function_settings,
       has_function_privilege('authenticated',p.oid,'EXECUTE') as authenticated_execute,
       has_function_privilege('anon',p.oid,'EXECUTE') as anon_execute
from pg_proc p join pg_namespace n on n.oid=p.pronamespace
where n.nspname='public' and p.proname in (
 'club_list_gocardless_finance_transactions','club_list_stripe_finance_transactions',
 'club_list_finance_reconciliation','club_list_finance_commerce_category_report_secure',
 'club_list_finance_madhouse_balance_secure','club_list_glow_finance_report','club_finance_member_counts_secure')
order by p.proname,p.oid::regprocedure::text;

select provider_type,provider_account_key,count(*) as transaction_count,
 count(*) filter(where reconciliation_state='matched') as linked_count,
 count(*) filter(where reconciliation_state<>'matched') as unlinked_count,
 count(*) filter(where provider_type='stripe' and r12_duplicate) as r12_duplicate_count
from public.club_provider_financial_transactions
where organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid
group by provider_type,provider_account_key order by provider_type,provider_account_key;

select provider_type,provider_account_key,count(*) as identity_link_count
from public.club_provider_customer_identity_links
where organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid
group by provider_type,provider_account_key order by provider_type,provider_account_key;

select conname,pg_get_constraintdef(c.oid) as definition
from pg_constraint c join pg_class t on t.oid=c.conrelid join pg_namespace n on n.oid=t.relnamespace
where n.nspname='public' and t.relname in ('club_provider_financial_transactions','club_provider_customer_identity_links')
order by t.relname,conname;

select to_regprocedure('public.club_link_verified_gocardless_customer(uuid,uuid,text,text,uuid,text,text)') as gocardless_link_rpc,
       has_function_privilege('service_role','public.club_link_verified_gocardless_customer(uuid,uuid,text,text,uuid,text,text)','EXECUTE') as service_role_execute,
       has_function_privilege('authenticated','public.club_link_verified_gocardless_customer(uuid,uuid,text,text,uuid,text,text)','EXECUTE') as authenticated_execute,
       has_function_privilege('anon','public.club_link_verified_gocardless_customer(uuid,uuid,text,text,uuid,text,text)','EXECUTE') as anon_execute;

select to_regprocedure('public.club_link_verified_stripe_customer(uuid,uuid,text,text,uuid,text,text)') as stripe_link_rpc,
       has_function_privilege('service_role','public.club_link_verified_stripe_customer(uuid,uuid,text,text,uuid,text,text)','EXECUTE') as service_role_execute,
       has_function_privilege('authenticated','public.club_link_verified_stripe_customer(uuid,uuid,text,text,uuid,text,text)','EXECUTE') as authenticated_execute,
       has_function_privilege('anon','public.club_link_verified_stripe_customer(uuid,uuid,text,text,uuid,text,text)','EXECUTE') as anon_execute;

select indexname,indexdef from pg_indexes where schemaname='public'
  and indexname='club_provider_customer_identity_links_stripe_customer_uq';

-- Reconfirm the updated 09:49 baseline (2,009 total; 1,312 allocated; 697
-- unallocated, including seven new imports and three existing transactions
-- updated, with zero import failures) without rejecting later legitimate
-- imports or allocations. Total and allocated baseline counts must not move backwards;
-- unallocated rows may decrease as reviewed identity links allocate history.
with expected(account,minimum_total,minimum_allocated) as (values
 ('carlton',610,335),('rotherham',1399,977)
), actual as (
 select provider_account_key,count(*) as total,
        count(*) filter(where reconciliation_state='matched' and customer_id is not null) as allocated
 from public.club_provider_financial_transactions
 where organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid and provider_type='gocardless'
 group by provider_account_key
)
select e.account,e.minimum_total,e.minimum_allocated,coalesce(a.total,0) as current_total,
       coalesce(a.allocated,0) as current_allocated,
       coalesce(a.total,0)>=e.minimum_total as total_baseline_preserved,
       coalesce(a.allocated,0)>=e.minimum_allocated as allocated_baseline_preserved
from expected e left join actual a on a.provider_account_key=e.account order by e.account;
select count(*) as gocardless_identity_links
from public.club_provider_customer_identity_links
where organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid and provider_type='gocardless';

-- Current totals should be at least 2,009 imported and 1,312 allocated.
select count(*) as current_total,
       count(*) filter(where reconciliation_state='matched' and customer_id is not null) as current_allocated,
       count(*) filter(where reconciliation_state<>'matched' or customer_id is null) as current_unallocated,
       count(*)>=2009 as updated_import_baseline_preserved,
       count(*) filter(where reconciliation_state='matched' and customer_id is not null)>=1312 as updated_allocation_baseline_preserved
from public.club_provider_financial_transactions
where organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid and provider_type='gocardless';

-- Compare every registered checksum with the release manifest.
