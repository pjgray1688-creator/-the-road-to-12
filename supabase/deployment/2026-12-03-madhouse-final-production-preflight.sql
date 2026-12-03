-- READ ONLY Madhouse Production preflight. No writes or temp objects.
-- Run before any migration decision. Rows returned by the first query are the
-- exact release candidates and required baseline dependencies.

select to_regclass('public.r12_schema_migrations') as migration_ledger,
       to_regclass('public.club_provider_financial_transactions') as provider_ledger,
       to_regclass('public.club_provider_customer_identity_links') as provider_identity_links;

with required(migration_name,expected_sha256) as (values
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
 ('supabase/migrations/2026-12-05-madhouse-collection-submission-safety.sql','2cbd0913708935eae39c04252451c223784f2119201760cb5f406cd47c706fb7'),
 ('supabase/migrations/2026-12-10-club-till-close-and-service-refunds.sql','bd55a2ce568fc73c1a6f7d40dc8c4e246a6609375a05df21d609f6e90494811b'),
 ('supabase/migrations/2026-11-13-club-glow-management-report-rpc.sql','52d1da6a99ededeb133a46714369a079a2a272993688cff21f879ef408602e4e'),
 ('supabase/migrations/2027-02-28-gocardless-financial-reconciliation-workflow.sql','55291c96574116a610a283af93c4b9c859dce379000b1fe90948d88b105b3844'),
 ('supabase/migrations/2027-03-02-gocardless-provider-customer-identity-links.sql','0a4b189a6cdafe0fed942497867ba634aac36774db7f84e5e2f00981c08ecfe0'),
 ('supabase/migrations/2027-01-12-two-stripe-merchant-isolation.sql','f89a058a73cb627720aca3246bae91c3be8a0e33fa08abc1a369b349fcc37c31')
)
select r.migration_name,r.expected_sha256,l.checksum as recorded_sha256,l.source,l.applied_at,
       (l.migration_name is not null) as ledger_present,
       (l.checksum=r.expected_sha256) as checksum_matches
from required r left join public.r12_schema_migrations l using(migration_name)
order by r.migration_name;

-- Required table/column inventory, including finance, Stripe and GoCardless.
with required(table_name,column_name) as (values
 ('club_orders','id'),('club_orders','organisation_id'),('club_orders','location_id'),('club_orders','status'),('club_orders','subtotal_minor'),('club_orders','discount_minor'),('club_orders','total_minor'),('club_orders','currency'),('club_orders','created_at'),
 ('club_order_items','id'),('club_order_items','order_id'),('club_order_items','organisation_id'),('club_order_items','product_name'),('club_order_items','quantity'),('club_order_items','line_total_minor'),('club_order_items','reporting_category'),
 ('club_payments','id'),('club_payments','organisation_id'),('club_payments','order_id'),('club_payments','amount_minor'),('club_payments','currency'),('club_payments','method'),('club_payments','status'),('club_payments','stripe_merchant_entity'),
 ('club_refunds','id'),('club_refunds','organisation_id'),('club_refunds','order_id'),('club_refunds','amount_minor'),('club_refunds','created_at'),
 ('club_refund_line_allocations','id'),('club_refund_line_allocations','refund_id'),('club_refund_line_allocations','order_item_id'),('club_refund_line_allocations','amount_minor'),
 ('club_glow_sales','organisation_id'),('club_glow_sales','location_id'),('club_glow_sales','amount_minor'),('club_glow_sales','status'),('club_glow_sales','created_at'),
 ('club_provider_financial_transactions','organisation_id'),('club_provider_financial_transactions','provider_type'),('club_provider_financial_transactions','provider_account_key'),('club_provider_financial_transactions','provider_transaction_reference'),('club_provider_financial_transactions','provider_status'),('club_provider_financial_transactions','amount_minor'),('club_provider_financial_transactions','currency'),('club_provider_financial_transactions','provider_created_at'),('club_provider_financial_transactions','customer_id'),('club_provider_financial_transactions','reconciliation_state'),('club_provider_financial_transactions','event_kind'),('club_provider_financial_transactions','gross_minor'),('club_provider_financial_transactions','fee_minor'),('club_provider_financial_transactions','net_minor'),('club_provider_financial_transactions','settlement_status'),('club_provider_financial_transactions','settlement_created_at'),('club_provider_financial_transactions','provider_metadata'),('club_provider_financial_transactions','r12_duplicate'),
 ('club_provider_customer_identity_links','organisation_id'),('club_provider_customer_identity_links','provider_type'),('club_provider_customer_identity_links','provider_account_key'),('club_provider_customer_identity_links','provider_customer_reference'),('club_provider_customer_identity_links','customer_id'),
 ('club_membership_schedule_imports','source_fingerprint'),('club_membership_schedule_import_rows','review_exclusions'),('club_membership_collection_handovers','emergency_suspended_at'),
 ('club_memberships','id'),('club_membership_holders','membership_id'),('club_customers','id'),('club_members','user_id'),('club_products','kind'),('club_locations','name'),('club_balance_accounts','currency'),('club_balance_entries','amount_delta_minor')
)
select r.table_name,r.column_name,
 exists(select 1 from information_schema.columns c where c.table_schema='public' and c.table_name=r.table_name and c.column_name=r.column_name) as exists
from required r order by r.table_name,r.column_name;

select required.table_name,required.grantee,required.privilege_type,
 has_table_privilege(required.grantee,to_regclass(format('public.%I',required.table_name)),required.privilege_type) as granted
from (values ('club_member_import_rows','service_role','SELECT'),
             ('club_member_import_identities','service_role','SELECT'),
             ('club_locations','service_role','SELECT')) required(table_name,grantee,privilege_type)
order by required.table_name;

-- Existing reporting/import RPC signatures, security mode, safe search path,
-- body, and role execution grants. Missing signatures appear with null values.
with required(name,signature) as (values
 ('club_list_finance_reconciliation','public.club_list_finance_reconciliation(uuid,timestamptz,timestamptz,uuid)'),
 ('club_list_glow_finance_report','public.club_list_glow_finance_report(uuid,timestamptz,timestamptz,uuid)'),
 ('club_list_finance_commerce_category_report_secure','public.club_list_finance_commerce_category_report_secure(uuid,timestamptz,timestamptz,uuid)'),
 ('club_list_finance_madhouse_balance_secure','public.club_list_finance_madhouse_balance_secure(uuid,timestamptz,timestamptz)'),
 ('club_finance_member_counts_secure','public.club_finance_member_counts_secure(uuid)'),
 ('club_list_gocardless_finance_transactions','public.club_list_gocardless_finance_transactions(uuid,timestamptz,timestamptz,integer)'),
 ('club_list_stripe_finance_transactions','public.club_list_stripe_finance_transactions(uuid,timestamptz,timestamptz,integer)'),
 ('club_claim_due_gocardless_collections','public.club_claim_due_gocardless_collections(integer,text,integer)'),
 ('club_authorize_gocardless_collection_submission','public.club_authorize_gocardless_collection_submission(uuid,text)'),
 ('club_approve_membership_schedule_import','public.club_approve_membership_schedule_import(uuid,uuid,text)'),
 ('club_capability_allowed','public.club_capability_allowed(uuid,uuid,text)'),
 ('club_location_authorized','public.club_location_authorized(uuid,uuid)')
)
select r.name,r.signature,p.oid::regprocedure as actual_signature,
 p.prosecdef as security_definer,p.proconfig as function_settings,
 coalesce(has_function_privilege('authenticated',p.oid,'EXECUTE'),false) as authenticated_execute,
 coalesce(has_function_privilege('anon',p.oid,'EXECUTE'),false) as anon_execute,
 pg_get_functiondef(p.oid) as definition
from required r left join pg_proc p on p.oid=to_regprocedure(r.signature)
order by r.name;

-- Provider ledger uniqueness/check constraints and current, aggregate-only
-- GoCardless evidence. No member names or payment references are returned.
select conname,pg_get_constraintdef(c.oid) as definition
from pg_constraint c join pg_class t on t.oid=c.conrelid join pg_namespace n on n.oid=t.relnamespace
where n.nspname='public' and t.relname in ('club_provider_financial_transactions','club_provider_customer_identity_links')
order by t.relname,conname;

select provider_type,provider_account_key,count(*) as transaction_count,
 count(*) filter(where reconciliation_state='matched') as linked_transaction_count,
 count(*) filter(where reconciliation_state<>'matched') as unlinked_transaction_count
from public.club_provider_financial_transactions
where organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid and provider_type='gocardless'
group by provider_type,provider_account_key order by provider_account_key;

select provider_type,provider_account_key,count(*) as identity_link_count
from public.club_provider_customer_identity_links
where organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid and provider_type='gocardless'
group by provider_type,provider_account_key order by provider_account_key;

-- Missing candidate migrations and checksum drift are determined by comparing
-- the ledger result above with the exact manifest and SHA-256 values.
