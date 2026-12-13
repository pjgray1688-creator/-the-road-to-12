-- READ-ONLY migration comparison for the existing R12 Launch Testing Preview.
-- Before running, confirm the Supabase dashboard project ref is cpfmddinellyohjcyefu.
-- Expected organisation: 59a3cef9-13ce-4ce3-b231-8011d3c678d4.
-- This query never applies SQL or writes to the migration ledger.
begin transaction read only;

select current_database() as database_name,
       current_user as sql_editor_role,
       to_regclass('public.r12_schema_migrations') as migration_ledger,
       to_regclass('public.club_organisations') as organisations,
       (select count(*) from public.club_organisations
         where id='59a3cef9-13ce-4ce3-b231-8011d3c678d4'::uuid) as expected_test_organisation_present;

with expected(migration_name, expected_checksum) as (values
  ('supabase/migrations/2026-11-13-club-finance-member-counts-rpc.sql','40de399f0b96be10aaa479ae8627a39dec15c29033405a0fefc9a96589c45a81'),
  ('supabase/migrations/2026-11-13-club-finance-revenue-breakdowns.sql','c33e0a275e5d539a9fc27f9d75c34c42cefa83b26ea9eba92a50137dbb39722a'),
  ('supabase/migrations/2026-11-13-club-glow-finance-report-rpc.sql','201736f84475b9f57d330033f728224fb75ececbbac6dc1654aaba75477a3d93'),
  ('supabase/migrations/2026-11-13-club-glow-management-report-rpc.sql','52d1da6a99ededeb133a46714369a079a2a272993688cff21f879ef408602e4e'),
  ('supabase/migrations/2026-12-02-club-customer-orders-workflow.sql','4bea8a9e9bf832534bd9a2b3952ad858e578294748c971c3bad6735ec3454a89'),
  ('supabase/migrations/2026-12-02-gocardless-financial-import-read-grants.sql','9eb233559cad73772c93829c100a8525d3657236dbb5729e0b1f87ca33895141'),
  ('supabase/migrations/2026-12-03-gocardless-finance-reporting-dates.sql','232cb7aab0acb7ea4de7a71600c1365559536f518553a47d91b003e5d05fc3c3'),
  ('supabase/migrations/2026-12-03-madhouse-finance-provider-read-grants.sql','0abde262908b3b066416dbfcf6cbff6a55c08c8bf7b2797336214a6dfe4459b6'),
  ('supabase/migrations/2026-12-04-madhouse-recurring-schedule-handover.sql','7aee08ae572e02ca0cd7b4af6aa3028692d171f75d6d2728e2a075afed8b354b'),
  ('supabase/migrations/2026-12-05-madhouse-collection-submission-safety.sql','2cbd0913708935eae39c04252451c223784f2119201760cb5f406cd47c706fb7'),
  ('supabase/migrations/2026-12-10-club-till-close-and-service-refunds.sql','bd55a2ce568fc73c1a6f7d40dc8c4e246a6609375a05df21d609f6e90494811b'),
  ('supabase/migrations/2026-12-11-club-pos-line-refunds.sql','5bdcf405392811c4ab53fc8f60bd1bbe1a5c90a89950a3054abb8529cbb72aac'),
  ('supabase/migrations/2026-12-13-stripe-webhook-classification-ledger.sql','dc8c856d2cfb14b486bb5399a42c9cf2ed31d227b95f8d7eb4eda3c7ca1a64de'),
  ('supabase/migrations/2026-12-13-stripe-webhook-connect-event-context.sql','178b7f0e458560dcef606747a758a6dc63fa5c22b5fc78acc276e71af87998e7'),
  ('supabase/migrations/2027-01-12-two-stripe-merchant-isolation.sql','f89a058a73cb627720aca3246bae91c3be8a0e33fa08abc1a369b349fcc37c31'),
  ('supabase/migrations/2027-02-28-gocardless-financial-reconciliation-workflow.sql','55291c96574116a610a283af93c4b9c859dce379000b1fe90948d88b105b3844'),
  ('supabase/migrations/2027-03-02-gocardless-provider-customer-identity-links.sql','0a4b189a6cdafe0fed942497867ba634aac36774db7f84e5e2f00981c08ecfe0'),
  ('supabase/migrations/2027-03-03-madhouse-finance-reporting-rpcs.sql','dbfd5fe9103f5acd629379aa3e16fe8b70ad7890b6643bcd027a65e0d140fd23'),
  ('supabase/migrations/2027-03-03-stripe-provider-financial-history.sql','c3f91aa27203e075c7c65472faacb1b7cbdcadbf53bf597e2625aac000bd2139'),
  ('supabase/migrations/2027-03-04-stripe-financial-history-deduplication-safety.sql','31bfc710e04a734073bbd4fab9be28d8a00d1b84394796bb97a946371c74e3b7'),
  ('supabase/migrations/2027-03-05-provider-customer-identity-duplicates.sql','f31e286c99d9ae4d419545514345088e480559bd681766c3fee3e391de5186e7'),
  ('supabase/migrations/2027-03-07-stripe-identity-constraint-correction.sql','e97130879236f6c54f8b1ee5f59694ccc02f36132a79d9dfa145c70a9e852c62'),
  ('supabase/migrations/2027-03-08-member-stripe-payment-history.sql','c3f25085cd3edb68bf63851299aed591ae4ea89952b8a3d60cea36c43456cc9c'),
  ('supabase/migrations/2027-03-09-stripe-dispute-import-and-commerce-classification.sql','3a5916ceea45352f2a365e5136f21a7843ac95fa3134e995d0f10d55a6ca6ca0'),
  ('supabase/migrations/2027-03-10-commerce-reporting-category-history-and-stripe-recovery.sql','732ececfaa0c5cc8bd7fa61db037095bded2b59f0e157c41b5d3042f3d711bfc'),
  ('supabase/migrations/2027-03-12-existing-member-stripe-payment-workflows.sql','9fec86a8e942094fcb52b78ec02e4808fc5c0348ee16b847741d2500a3c259cc'),
  ('supabase/migrations/2027-03-13-glow-zone-stripe-customer-purchases.sql','cf456fa3333cdf6a13b0783bf44130313c854e2566a5eb43f81c4c1bc70fa84c'),
  ('supabase/migrations/2027-03-14-madhouse-membership-join-rowtype-fix.sql','ee9d11ce1dc1bfabf4fb88f1da499f70400af1417dbc1cd58e23881c09f45e40'),
  ('supabase/migrations/2027-03-15-madhouse-stripe-acceptance-corrections.sql','616c204ee9a5b00ae32d5ab7a0aeeca009c507f32877ee88f3ed5c77c0264576'),
  ('supabase/migrations/2027-03-16-stripe-membership-webhook-audit-context.sql','633753eb101dcbb6cedd2c780086f5d36ab12ea9056b796d681e3478a96e6875'),
  ('supabase/migrations/2027-03-17-stripe-initial-period-boundary-recovery.sql','cf27c8d4c8831d76df94063f7ec29bfb7b3d2df6d9ebb0bcb00377f9eab48057'),
  ('supabase/migrations/2027-03-18-madhouse-canonical-replay-reconciliation.sql','8a26211303de4d08d782c0462b60367fd2acf98ac1c1764aaac666c5767167ea'),
  ('supabase/migrations/2027-03-19-isolated-acceptance-ledger-checksum.sql','6217981bc701688bffa64037d23ed5e52904890411c8132f3e48b833714f6160'),
  ('supabase/migrations/2027-03-20-madhouse-membership-agreement-acceptance.sql','f642bacdb8ae22ca9367eb8833f5cc796dbdb7b80a74c061fc0ea0fbbd5c1a00'),
  ('supabase/migrations/2027-03-20-member-self-service-identity-resolution.sql','11a399bbcff01c2597a0e7cdf63922cac250cd24f3d75e258f3071b850d5e593'),
  ('supabase/migrations/2027-03-21-member-identity-authorization-order.sql','0082ce4199c2701626a2c53ebf8a3e041e29781f8a403d65ab5ae4ef295c837e'),
  ('supabase/migrations/2027-03-22-member-venue-access-status.sql','7012f563a6f1cb00a0636e65f919242eccc579747cba7ce01b8a8702b6132b2a'),
  ('supabase/migrations/2027-02-08-club-six-digit-door-access-pins.sql','cc674dc0bbfb5b2f91495291182dfafcec8338ffc728127a97a41d64f0b843bb'),
  ('supabase/migrations/2027-03-06-membership-schedule-materialization.sql','2b736c498d502efea4d5dc52bb769905169bba5a20d1a70512304576cab5eccc'),
  ('supabase/migrations/2027-03-18-existing-member-stripe-payment-management.sql','315eeca2bf67c3e15af95fc78c7dc7f6ab3ef188f418d7e717ed6f23fa7e5f82')
)
select e.migration_name,
       e.expected_checksum,
       m.checksum as installed_checksum,
       m.source,
       m.applied_at,
       case when m.migration_name is null then 'ABSENT_REVIEW_DEPENDENCIES'
            when lower(m.checksum)=e.expected_checksum then 'MATCH'
            else 'CHECKSUM_MISMATCH_STOP' end as ledger_status
from expected e
left join public.r12_schema_migrations m using (migration_name)
order by e.migration_name;

rollback;
